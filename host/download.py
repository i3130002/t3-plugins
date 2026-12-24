"""Fetch public packages into memory without running repository code."""
import hashlib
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
import zipfile
from urllib.parse import quote, urlsplit

LIMIT = 4 * 1024 * 1024
FILE_LIMIT = 262144
FILES = ("manifest.json", "plugin.js")
GITHUB_REPO = re.compile(r"https://github\.com/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/([A-Za-z0-9._-]{1,100})/?", re.ASCII)
HOST_PATTERN = re.compile(r"[a-z0-9.-]+", re.ASCII)
ROOT_MANIFEST = re.compile(r"[A-Za-z0-9._-]+/manifest\.json", re.ASCII)
HEX_SHA = re.compile(r"[0-9a-f]{40}", re.ASCII)
ALLOWED_COMPRESSIONS = (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)


def resolve_public(host: str) -> str:
    """Resolve a public non-multicast IPv4/IPv6 address for host pinning."""
    infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    candidates: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
    for _, _, _, _, sockaddr in infos:
        ip = ipaddress.ip_address(sockaddr[0])
        mapped = getattr(ip, "ipv4_mapped", None)
        if mapped is not None:
            ip = mapped
        if ip.is_global and not ip.is_multicast:
            candidates.append(ip)
    for version in (4, 6):
        for ip in candidates:
            if ip.version == version:
                return f"[{ip}]" if version == 6 else str(ip)
    raise ValueError("Public hosts only")


def fetch(url: str, limit: int = LIMIT, headers: tuple[str, ...] = ()) -> bytes:
    """Pin a public address and prohibit redirects, globbing, credentials, proxies and oversized streams."""
    target = urlsplit(url)
    host = target.hostname or ""
    if target.scheme != "https" or target.netloc != host or not HOST_PATTERN.fullmatch(host):
        raise ValueError("Expected a direct HTTPS URL")
    address = resolve_public(host)
    cmd = [
        "curl", "-q", "-g", "--fail", "--silent", "--noproxy", "*",
        "--proto", "=https", "--resolve", f"{host}:443:{address}",
        "--max-time", "18", "--max-filesize", str(limit),
    ]
    for header in headers:
        cmd.extend(["-H", header])
    cmd.extend(["--", url])
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env={"PATH": os.defpath},
    )
    chunks: list[bytes] = []
    total = 0
    try:
        assert proc.stdout is not None
        while True:
            chunk = proc.stdout.read(65536)
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                proc.kill()
                raise ValueError("Response too large")
            chunks.append(chunk)
        if proc.wait(timeout=20) != 0:
            raise ValueError("Download failed")
    except Exception:
        proc.kill()
        proc.wait()
        raise
    return b"".join(chunks)


def download_zip(url: str) -> bytes:
    """Fetch a direct HTTPS .zip archive."""
    target = urlsplit(url)
    if not target.path.endswith(".zip"):
        raise ValueError("Expected a direct HTTPS ZIP link")
    return fetch(url, limit=LIMIT)


def unpack(data: bytes) -> dict[str, str]:
    """Read two regular files only. No archive paths are written to disk."""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = archive.namelist()
        roots = [
            name.removesuffix("manifest.json")
            for name in names
            if name == "manifest.json" or ROOT_MANIFEST.fullmatch(name)
        ]
        if len(roots) != 1 or roots[0] in ("../", "./"):
            raise ValueError("Missing or ambiguous manifest")
        result = {}
        for name in FILES:
            entry_path = roots[0] + name
            info = archive.getinfo(entry_path)
            mode = info.external_attr >> 16
            file_type = stat.S_IFMT(mode)
            if (names.count(entry_path) != 1 or
                    info.file_size > FILE_LIMIT or
                    info.compress_type not in ALLOWED_COMPRESSIONS or
                    (file_type and file_type != stat.S_IFREG)):
                raise ValueError("Invalid package file")
            with archive.open(info) as stream:
                raw = stream.read(FILE_LIMIT + 1)
            if len(raw) > FILE_LIMIT:
                raise ValueError("File too large")
            result[name] = raw.decode("utf-8")
        return result


def github(owner: str, repo: str, getter=fetch) -> dict[str, str]:
    """Fetch manifest.json and plugin.js from one resolved default-branch tree snapshot via content-addressed blobs."""
    if repo.endswith(".git"):
        repo = repo[:-4]
    if not repo or repo in (".", ".."):
        raise ValueError("Invalid GitHub repository")
    api_headers = ("User-Agent: t3-plugins", "Accept: application/vnd.github+json")
    meta = json.loads(getter(f"https://api.github.com/repos/{owner}/{repo}", LIMIT, api_headers).decode("utf-8"))
    branch = meta.get("default_branch")
    if not isinstance(branch, str) or not branch or len(branch) > 255:
        raise ValueError("Missing default branch")
    encoded_branch = quote(branch, safe="")
    commits = json.loads(
        getter(f"https://api.github.com/repos/{owner}/{repo}/commits?sha={encoded_branch}&per_page=1", LIMIT, api_headers).decode("utf-8")
    )
    if not isinstance(commits, list) or not commits or not isinstance(commits[0], dict):
        raise ValueError("Missing default branch commit")
    tree_sha = commits[0].get("commit", {}).get("tree", {}).get("sha")
    if not isinstance(tree_sha, str) or not HEX_SHA.fullmatch(tree_sha):
        raise ValueError("Invalid repository tree")
    tree_doc = json.loads(
        getter(f"https://api.github.com/repos/{owner}/{repo}/git/trees/{tree_sha}", LIMIT, api_headers).decode("utf-8")
    )
    entries = tree_doc.get("tree")
    if not isinstance(entries, list):
        raise ValueError("Invalid repository tree")
    by_path = {}
    for entry in entries:
        if isinstance(entry, dict) and entry.get("path") in FILES:
            if entry["path"] in by_path:
                raise ValueError("Duplicate package file")
            by_path[entry["path"]] = entry
    result = {}
    raw_headers = ("User-Agent: t3-plugins", "Accept: application/vnd.github.raw+json")
    for name in FILES:
        entry = by_path.get(name)
        if not entry:
            raise ValueError("Missing regular file")
        size = entry.get("size")
        sha = entry.get("sha")
        if (entry.get("type") != "blob" or
                entry.get("mode") not in ("100644", "100755") or
                not isinstance(size, int) or isinstance(size, bool) or
                size < 0 or size > FILE_LIMIT or
                not isinstance(sha, str) or not HEX_SHA.fullmatch(sha)):
            raise ValueError("Invalid package file")
        raw = getter(f"https://api.github.com/repos/{owner}/{repo}/git/blobs/{sha}", FILE_LIMIT, raw_headers)
        if len(raw) > FILE_LIMIT:
            raise ValueError("File too large")
        blob_sha = hashlib.sha1(f"blob {len(raw)}\0".encode("ascii") + raw).hexdigest()
        if blob_sha != sha:
            raise ValueError("Blob digest mismatch")
        result[name] = raw.decode("utf-8")
    return result


def resolve_package(source: str) -> dict[str, str]:
    match = GITHUB_REPO.fullmatch(source)
    if match:
        return github(match.group(1), match.group(2))
    return unpack(download_zip(source))


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_FSIZE, (16 * LIMIT, 16 * LIMIT))
    resource.setrlimit(resource.RLIMIT_AS, (512 * 1024**2, 512 * 1024**2))
    source = sys.stdin.readline().strip()
    print(json.dumps(resolve_package(source)))
