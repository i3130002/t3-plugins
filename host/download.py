"""Fetch public packages into memory without running repository code."""
import io
import ipaddress
import json
import os
import re
import resource
import socket
import stat
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from urllib.parse import urlsplit

LIMIT = 4 * 1024 * 1024
FILES = ("manifest.json", "plugin.js")


def download(url: str) -> bytes:
    """Pin a public address and prohibit redirects, credentials and proxies."""
    target = urlsplit(url)
    host = target.hostname or ""
    if (target.scheme != "https" or target.netloc != host or
            not re.fullmatch(r"[a-z0-9.-]+", host) or not target.path.endswith(".zip")):
        raise ValueError("Expected a direct HTTPS ZIP link")
    address = socket.gethostbyname(host)
    if not ipaddress.ip_address(address).is_global or ipaddress.ip_address(address).is_multicast:
        raise ValueError("Public hosts only")
    result = subprocess.run(
        ["curl", "-q", "--fail", "--silent", "--noproxy", "*", "--proto", "=https",
         "--resolve", f"{host}:443:{address}", "--max-time", "18",
         "--max-filesize", str(LIMIT), "--", url],
        capture_output=True, check=True, timeout=20,
    )
    return result.stdout


def unpack(data: bytes) -> dict[str, str]:
    """Read two regular files only. No archive paths are written to disk."""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = archive.namelist()
        roots = [name.removesuffix("manifest.json") for name in names
                 if name == "manifest.json" or re.fullmatch(r"[\w.-]+/manifest.json", name)]
        if len(roots) != 1 or roots[0] in ("../", "./"):
            raise ValueError("Missing or ambiguous manifest")
        result = {}
        for name in FILES:
            path = roots[0] + name
            info = archive.getinfo(path)
            if names.count(path) != 1 or info.file_size > 262144 or stat.S_ISLNK(info.external_attr >> 16):
                raise ValueError("Invalid package file")
            result[name] = archive.read(info).decode("utf-8")
        return result


def github(repo: str) -> dict[str, str]:
    """Clone without checkout, hooks, submodules, credentials or local Git configuration."""
    with tempfile.TemporaryDirectory(dir=".plugin-state") as directory:
        def git(*args: str) -> bytes:
            return subprocess.run(
                ["git", "-c", "http.followRedirects=false", "-c", "core.hooksPath=/dev/null", *args],
                cwd=directory, capture_output=True, check=True, timeout=20,
                env={"PATH": os.defpath, "HOME": str(Path(directory).resolve()),
                     "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0",
                     "GIT_ALLOW_PROTOCOL": "https"},
            ).stdout
        git("clone", "--depth=1", "--no-checkout", "--single-branch", "--no-tags",
            "--filter=blob:none", "--", repo, ".")
        result = {}
        for name in FILES:
            if not git("ls-tree", "HEAD", "--", name).startswith(b"100"):
                raise ValueError("Missing regular file")
            if int(git("cat-file", "-s", "HEAD:" + name)) > 262144:
                raise ValueError("File too large")
            result[name] = git("show", "HEAD:" + name).decode("utf-8")
        return result


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_FSIZE, (16 * LIMIT, 16 * LIMIT))
    resource.setrlimit(resource.RLIMIT_AS, (512 * 1024**2, 512 * 1024**2))
    source = sys.stdin.readline().strip()
    if re.fullmatch(r"https://github\.com/[\w-]+/[\w.-]+/?", source):
        package = github(source)
    else:
        package = unpack(download(source))
    print(json.dumps(package))
