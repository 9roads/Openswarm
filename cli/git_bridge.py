"""One stock Git operation in the guest. The SDK pipes carry no URLs or credentials."""

from http.server import BaseHTTPRequestHandler, HTTPServer
import os
import secrets
import struct
import subprocess
import sys
import tempfile
import threading
import zlib


MAX_REQUEST = 5 * 1024 * 1024 + 2048
MAX_RESPONSE = 8 * 1024 * 1024


class Bridge(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(45)

    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.path != self.server.path + "/info/refs?service=" + self.server.service:
            return self.send_error(404)
        self.exchange(b"", "advertisement")

    def do_POST(self):
        service = self.server.service
        if (self.path != self.server.path + "/" + service
                or self.headers.get("Content-Type") != "application/x-" + service + "-request"):
            return self.send_error(404)
        length = int(self.headers.get("Content-Length", "0"))
        if length < 1 or length > MAX_REQUEST or "Transfer-Encoding" in self.headers:
            return self.send_error(413)
        body = self.rfile.read(length)
        if len(body) != length:
            return self.send_error(400)
        encoding = self.headers.get("Content-Encoding")
        if encoding == "gzip" and service == "git-upload-pack":
            decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
            body = decoder.decompress(body, 65537)
            if not decoder.eof or decoder.unused_data or len(body) > 65536:
                return self.send_error(413)
        elif encoding:
            return self.send_error(415)
        self.exchange(body, "result")

    def exchange(self, body, kind):
        # Zero is the discovery frame. All other frames are smart HTTP POST bodies.
        sys.stdout.buffer.write(struct.pack(">I", len(body)) + body)
        sys.stdout.buffer.flush()
        header = sys.stdin.buffer.read(4)
        if len(header) != 4:
            return self.send_error(502)
        length, = struct.unpack(">I", header)
        if length < 1 or length > MAX_RESPONSE:
            return self.send_error(502)
        self.send_response(200)
        self.send_header("Content-Type", "application/x-" + self.server.service + "-" + kind)
        self.send_header("Content-Length", str(length))
        self.end_headers()
        while length:
            chunk = sys.stdin.buffer.read(min(length, 65536))
            if not chunk:
                raise EOFError("Interrupted Git response")
            self.wfile.write(chunk)
            length -= len(chunk)


def run(operation, oid, ref):
    sending = operation == "push"
    with HTTPServer(("127.0.0.1", 0), Bridge) as server, tempfile.TemporaryDirectory() as temp:
        server.path = "/" + secrets.token_hex(16) + ".git"
        server.service = "git-receive-pack" if sending else "git-upload-pack"
        url = f"http://127.0.0.1:{server.server_port}" + server.path
        threading.Thread(target=server.serve_forever, daemon=True).start()
        git = ["/usr/bin/git", "-c", "core.hooksPath=/dev/null", "-c", "credential.helper=",
               "-c", "protocol.allow=never", "-c", "protocol.http.allow=always",
               "-c", "http.followRedirects=false", "-c", "http.postBuffer=6291456",
               "-c", "fetch.fsckObjects=true", "-c", "transfer.fsckObjects=true",
               "-c", "protocol.version=2", "-c", "fetch.negotiationAlgorithm=noop"]
        env = {
            "PATH": "/usr/bin:/bin", "HOME": temp, "GIT_TERMINAL_PROMPT": "0",
            "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_NO_REPLACE_OBJECTS": "1", "GIT_LFS_SKIP_SMUDGE": "1",
        }

        def invoke(*args, data=b""):
            return subprocess.check_output(git + list(args), env=env, input=data,
                                           cwd=temp if sending else None, timeout=90)

        if sending:
            # No push configuration or local shallow boundaries from the research repo.
            invoke("init", "--bare", "--template=", "-q")
            env["GIT_OBJECT_DIRECTORY"] = os.path.join(os.getcwd(), ".git", "objects")
            result = invoke("push", "--porcelain", "--no-recurse-submodules", url, oid + ":" + ref)
            if not any(line.startswith(b"*\t") and line.split(b"\t")[1].endswith(b":" + ref.encode())
                       for line in result.splitlines()):
                raise SystemExit("Missing create acknowledgement")
        else:
            local = "refs/swarm/fetch/" + oid
            # A depth-limited fetch of an existing local commit would truncate
            # its visible ancestry in every worktree sharing this object store.
            # Still confirm the server's exact mapping for every new checkout.
            known = invoke("cat-file", "--batch-check", data=(oid + "\n").encode())
            if known.startswith((oid + " commit ").encode()):
                target = invoke("ls-remote", "--refs", "--exit-code", url, ref)
                if target != (oid + "\t" + ref + "\n").encode():
                    raise SystemExit("Unexpected published ref")
                invoke("update-ref", "--no-deref", local, oid)
            else:
                invoke("fetch", "--depth=1", "--no-write-fetch-head", "--no-auto-maintenance",
                       "--no-tags", "--no-recurse-submodules", url, ref + ":" + local)
            if invoke("rev-parse", "--verify", local).strip() != oid.encode():
                raise SystemExit("Fetched a different tip")


if __name__ == "__main__":
    try:
        run(*sys.argv[1:])
    except subprocess.CalledProcessError:
        raise SystemExit("Git transfer failed") from None
