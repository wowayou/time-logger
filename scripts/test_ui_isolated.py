#!/usr/bin/env python3
"""Run the local Playwright suite without host network-change notifications.

Linux/WSL only. Run as an ordinary user with unprivileged namespaces enabled.
The private link preserves the browsers' native online/offline transitions.
No connection to the host or external networks is required.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys


def ip(*args: str) -> bytes:
    return subprocess.check_output(["ip", *args], timeout=5)


def run_private() -> None:
    # Check the caller's namespace before touching even the loopback interface.
    # Pass the namespace handle across unshare. The child may not read its
    # parent's /proc entry after the user namespace changes.
    fd = int(os.environ.pop("TIMELOGGER_PARENT_NET_FD"))
    parent = os.fstat(fd)
    os.close(fd)
    if os.path.samestat(os.stat("/proc/self/ns/net"), parent):
        raise SystemExit("Refusing to configure the caller's network.")
    if [link["ifname"] for link in json.loads(ip("-j", "link", "show"))] != ["lo"]:
        raise SystemExit("Expected an empty network namespace with only loopback.")

    ip("link", "set", "lo", "up")
    # Loopback alone makes navigator.onLine false on both engines. The two ends
    # of this virtual cable remain inside this namespace, with no host uplink.
    ip("link", "add", "test0", "type", "veth", "peer", "name", "test1")
    for interface, address in [("test0", "198.18.0.1/30"), ("test1", "198.18.0.2/30")]:
        ip("addr", "add", address, "dev", interface)
        ip("link", "set", interface, "up")
    ip("route", "add", "default", "via", "198.18.0.2", "dev", "test0")

    os.environ["PLAYWRIGHT_JSON_OUTPUT_FILE"] = "test-results/isolated/report.json"
    os.execvp("npm", [
        "npm", "run", "test:ui", "--", *sys.argv[2:], "--retries=0",
        "--global-timeout=1800000", "--output=test-results/isolated", "--reporter=line,json",
    ])


if __name__ == "__main__":
    if sys.platform != "linux":
        raise SystemExit("This test launcher requires Linux or WSL.")
    if "TIMELOGGER_PARENT_NET_FD" in os.environ and sys.argv[1:2] == ["--private"]:
        run_private()
    if os.geteuid() == 0:
        raise SystemExit("Run as an ordinary user without sudo.")
    script = Path(__file__).resolve()
    # The namespace disappears with its last process, even on a failed test.
    fd = os.open("/proc/self/ns/net", os.O_RDONLY)
    os.set_inheritable(fd, True)
    os.environ["TIMELOGGER_PARENT_NET_FD"] = str(fd)
    os.chdir(script.parent.parent)
    os.execvp("unshare", [
        "unshare", "--user", "--map-root-user", "--net", "--",
        sys.executable, str(script), "--private", *sys.argv[1:],
    ])
