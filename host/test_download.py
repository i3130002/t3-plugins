"""Regression tests for host/download.py security boundaries."""
import hashlib
import io
import json
import stat
import unittest
import zipfile
from unittest import mock

import download


def make_zip(entries: list[tuple[str, bytes, int, int]]) -> bytes:
    """Build an in-memory ZIP from (name, content, compress_type, external_attr)."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, content, comp, attr in entries:
            info = zipfile.ZipInfo(name)
            info.compress_type = comp
            info.external_attr = attr
            zf.writestr(info, content)
    return buf.getvalue()


def git_blob_sha(content: bytes) -> str:
    return hashlib.sha1(f"blob {len(content)}\0".encode("ascii") + content).hexdigest()


class FakeProc:
    def __init__(self, chunks: list[bytes], rc: int = 0):
        self._chunks = list(chunks)
        self._rc = rc
        self.killed = False
        self.stdout = self

    def read(self, _n: int = -1) -> bytes:
        return self._chunks.pop(0) if self._chunks else b""

    def kill(self) -> None:
        self.killed = True

    def wait(self, timeout=None) -> int:
        return -9 if self.killed else self._rc


class DownloadTests(unittest.TestCase):
    def test_unpack_valid_root_and_single_folder(self):
        reg_mode = (stat.S_IFREG | 0o644) << 16
        perm_only_mode = 0o644 << 16
        data = make_zip([
            ("pkg/manifest.json", b'{"id":"demo"}', zipfile.ZIP_DEFLATED, reg_mode),
            ("pkg/plugin.js", b"function price(){return [0,0,0,0]}", zipfile.ZIP_STORED, perm_only_mode),
        ])
        out = download.unpack(data)
        self.assertEqual(out["manifest.json"], '{"id":"demo"}')
        self.assertIn("price", out["plugin.js"])

    def test_unpack_rejects_symlinks_unsupported_compression_and_oversized(self):
        symlink_mode = (stat.S_IFLNK | 0o777) << 16
        reg_mode = (stat.S_IFREG | 0o644) << 16

        sym_zip = make_zip([
            ("manifest.json", b'{"id":"demo"}', zipfile.ZIP_STORED, reg_mode),
            ("plugin.js", b"/etc/passwd", zipfile.ZIP_STORED, symlink_mode),
        ])
        with self.assertRaises(ValueError):
            download.unpack(sym_zip)

        bzip_zip = make_zip([
            ("manifest.json", b'{"id":"demo"}', zipfile.ZIP_BZIP2, reg_mode),
            ("plugin.js", b"x", zipfile.ZIP_STORED, reg_mode),
        ])
        with self.assertRaises(ValueError):
            download.unpack(bzip_zip)

        big_zip = make_zip([
            ("manifest.json", b'{"id":"demo"}', zipfile.ZIP_STORED, reg_mode),
            ("plugin.js", b"a" * (download.FILE_LIMIT + 1), zipfile.ZIP_DEFLATED, reg_mode),
        ])
        with self.assertRaises(ValueError):
            download.unpack(big_zip)

    def test_fetch_enforces_globoff_minimal_env_and_streamed_byte_limit(self):
        captured = {}

        def fake_popen(cmd, **kwargs):
            captured["cmd"] = cmd
            captured["env"] = kwargs["env"]
            return FakeProc([b"x" * 65536, b"y" * 65536])

        with mock.patch.object(download, "resolve_public", return_value="93.184.216.34"), \
             mock.patch.object(download.subprocess, "Popen", side_effect=fake_popen):
            with self.assertRaisesRegex(ValueError, "too large"):
                download.fetch("https://example.com/{a,b}.zip", limit=100000)

        self.assertIn("-g", captured["cmd"])
        self.assertEqual(captured["env"], {"PATH": download.os.defpath})

    def test_resolve_public_rejects_private_multicast_and_v4_mapped(self):
        for bad_ip in ("127.0.0.1", "10.0.0.5", "169.254.169.254", "224.0.0.1", "::ffff:127.0.0.1"):
            with mock.patch.object(download.socket, "getaddrinfo", return_value=[(0, 0, 0, "", (bad_ip, 443))]):
                with self.assertRaises(ValueError):
                    download.resolve_public("example.com")

    def test_github_pins_tree_verifies_blob_sha_and_rejects_symlinks_or_oversized(self):
        manifest = b'{"id":"demo"}'
        plugin = b"function price(){return [0,0,0,0]}"
        m_sha = git_blob_sha(manifest)
        p_sha = git_blob_sha(plugin)
        tree_sha = "a" * 40

        responses = {
            "https://api.github.com/repos/alice/demo": json.dumps({"default_branch": "release/v1"}).encode(),
            "https://api.github.com/repos/alice/demo/commits?sha=release%2Fv1&per_page=1": json.dumps([
                {"commit": {"tree": {"sha": tree_sha}}}
            ]).encode(),
            f"https://api.github.com/repos/alice/demo/git/trees/{tree_sha}": json.dumps({
                "tree": [
                    {"path": "manifest.json", "mode": "100644", "type": "blob", "size": len(manifest), "sha": m_sha},
                    {"path": "plugin.js", "mode": "100644", "type": "blob", "size": len(plugin), "sha": p_sha},
                ]
            }).encode(),
            f"https://api.github.com/repos/alice/demo/git/blobs/{m_sha}": manifest,
            f"https://api.github.com/repos/alice/demo/git/blobs/{p_sha}": plugin,
        }
        result = download.github("alice", "demo.git", getter=lambda url, _limit, _headers=(): responses[url])
        self.assertEqual(result, {"manifest.json": manifest.decode(), "plugin.js": plugin.decode()})

        # Reject symlink mode 120000
        sym_responses = dict(responses)
        sym_responses[f"https://api.github.com/repos/alice/demo/git/trees/{tree_sha}"] = json.dumps({
            "tree": [
                {"path": "manifest.json", "mode": "100644", "type": "blob", "size": len(manifest), "sha": m_sha},
                {"path": "plugin.js", "mode": "120000", "type": "blob", "size": len(plugin), "sha": p_sha},
            ]
        }).encode()
        with self.assertRaises(ValueError):
            download.github("alice", "demo", getter=lambda url, _limit, _headers=(): sym_responses[url])

        # Reject blob SHA mismatch (inconsistent revision)
        tampered = dict(responses)
        tampered[f"https://api.github.com/repos/alice/demo/git/blobs/{p_sha}"] = b"tampered"
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            download.github("alice", "demo", getter=lambda url, _limit, _headers=(): tampered[url])

        # Reject dot/Unicode GitHub URLs
        self.assertIsNone(download.GITHUB_REPO.fullmatch("https://github.com/alice/éxample"))
        with self.assertRaises(ValueError):
            download.github("alice", "..", getter=lambda *_a: b"{}")


if __name__ == "__main__":
    unittest.main()
