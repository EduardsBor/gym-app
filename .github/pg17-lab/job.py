"""Synthetic PG17 Linux rehearsal. Stage public assets first. No hosted connector."""
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

Path = pathlib.Path
REF = "414fb3089cef290db107ac33dcc82e0ce1859383"
APP = "4e224d6e2d524638b00d9b6deab678b70d19eeae"
IMAGE = "docker.io/library/postgres@sha256:73bedc9eaa0121b92b9b26bb52e5141b3f6f37479c7ef913c0160455763ca80a"
CONFIG = "sha256:018dbecf6a31cfed1f83c218b5e428a52ac389ad46e495f72831641db49d85a9"
NODE = "node-v24.24.0-linux-x64.tar.xz"
REST = "postgrest-v16.8-linux-static-x86-64.tar.xz"
PINS = {
    "ack-lab.sql": "e3a48aed028b156eff65076c204c37e017bdcaecf6db87bcb0e688d309e8212d",
    "acl-minimal.sql": "cd8f93a2f26a17259abb4b5c9e61ee002fcca52bec72e6ec09cee7f9e56b7a71",
    "acl-review.sql": "a1d688e6325491532d98402390e874847813510b8139b766dfa000cb8a55f739",
    "arm-lab.sql": "21a8070a8756a86b2e185401650533f681be222a13ac87f65a391befdc9c0560",
    "checks.cjs": "e1e7639b3ae31e0f4ea04c20451396c761e602c489fbd94a530b4a9cec393d40",
    "exclusive-lab.sql": "12e7d2c5a4ec9b2f57c846fb8b920eca993a0a3ec05a2ac745786faf91b1cfa4",
    "freeze-lab.sql": "af90adf1a18db288c1e68afb2e128040ef1b717e5923654a6580a3bbfcd46358",
    "gap.sql": "b5894e10a0bb3f5dd676b651814116eb2829b93aa8d1b34f7d683c92c9e3ded1",
    "inputs.json": "f13f0032aedd6a82b5c010bdf1670db23c256413cab390e8853f2b590ed2fbd3",
    "native.cjs": "ba4e18ee232291a52a7da21fae37ee8bc4679f555b5f0680388e4d26e7d244f2",
    "next.sql": "439d2da9050b680bed70aa1cf9802966f93a6bfb3e5395c8dea344d9f50b027d",
    "pins.cjs": "998bf2a3e4c36b341be11a151a0d05cd0df700d8f183e3b4529ed6dc0912de89",
    "probe.sql": "0a7c18fa6ecd1d9dfae33cab3a6963400aacc784380981d96f92bfdaa3514297",
    "release-lab.sql": "981a7a3d749df5ea26ccc285eb7e38199aafe1ff4031f7399842a622469d947e"
}
phase = "eligibility"


def check(ok):
    if not ok:
        raise ValueError("gate")


def sha(b):
    return hashlib.sha256(b).hexdigest()


def call(*args, limit=30):
    r = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, timeout=limit, check=True)
    return r.stdout


def stage(src, repo, package):
    for name, digest in PINS.items():
        b = (src / name).read_bytes()
        check(sha(b) == digest)
        (package / name).write_bytes(b)
    doc = json.loads((package / "inputs.json").read_bytes())
    check(doc["ci"] == REF and doc["app"] == APP)
    check(call("git", "-C", repo, "rev-parse", "HEAD").decode().strip() == REF)
    base = repo / ".github/p0-qa"

    def pairs(file):
        items = [s.split() for s in (base / file).read_text().splitlines()]
        d = {name: h for h, name in items}
        check(len(d) == len(items) == 12)
        return d

    shas = pairs("pins.sha256")
    blobs = pairs("pins.txt")
    check(len(doc["inputs"]) == 12 and len({x["name"] for x in doc["inputs"]}) == 12)
    out = package / "inputs"
    out.mkdir()
    kept = 0
    for item in doc["inputs"]:
        name = item["name"]
        check(re.fullmatch(r"(sql|vendor)/[\w.-]+\.(sql|cjs|js)", name))
        path = (base if name.startswith(("sql/005", "sql/006")) else repo) / name
        b = path.read_bytes()
        check(sha(b) == shas[name] == item["sha256"])
        framed = b"blob %d\0" % len(b) + b
        check(hashlib.sha1(framed).hexdigest() == blobs[name] == item["blob"])
        check(item["candidate"] == (name.endswith(".sql") or name == "vendor/supabase.js"))
        if name.endswith(".sql") or name in ("sql/006_catalog_gateway.cjs", "vendor/supabase.js"):
            target = out / (path.name if name.endswith(".sql") else name)
            target.parent.mkdir(exist_ok=True)
            with target.open("xb") as file:
                file.write(b)
            kept += 1
    check(kept == 8 and sum(x["candidate"] for x in doc["inputs"]) == 7)
    return base


def assets(base, tmp, bins):
    for name, prefix, digest in [
        (NODE, "https://nodejs.org/dist/v24.24.0/", "e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17"),
        (REST, "https://github.com/PostgREST/postgrest/releases/download/v16.8/", "b71a3d14938c9539d04080d14ecfb21bf2ee010feb8f20261abd38eabcaf2fac"),
    ]:
        check(digest + "  " + name in (base / "linux-assets.sha256").read_text().splitlines())
        file = tmp / name
        call("curl", "-q", "--fail", "--silent", "--location", "--proto", "=https", "--proto-redir",
             "=https", "--max-time", "90", "--output", file, prefix + name, limit=100)
        check(sha(file.read_bytes()) == digest)
    call("tar", "-xJf", tmp / NODE, "-C", bins, "--strip-components=2", "node-v24.24.0-linux-x64/bin/node")
    call("tar", "-xJf", tmp / REST, "-C", bins, "postgrest")
    check({f.name for f in bins.iterdir()} == {"node", "postgrest"})
    for f in bins.iterdir():
        check(f.is_file() and not f.is_symlink())
        f.chmod(0o555)
    call("docker", "pull", "--platform=linux/amd64", IMAGE, limit=145)
    meta = json.loads(call("docker", "image", "inspect", IMAGE))[0]
    check((meta["Os"], meta["Architecture"], meta["Id"]) == ("linux", "amd64", CONFIG))


def validate(output, status):
    lines = output.decode().splitlines()
    for line in lines:
        if re.fullmatch(r"not ok [1-9]\d? - [a-zA-Z0-9-]+ (?:guard|(?:native|checks):[1-9]\d{0,3})", line):
            print(line)
    check(status == 0)
    check(lines[-2:] == ["1..95", "# synthetic PG17.11+SDK two rounds complete"])
    timings = []
    count = 0
    for line in lines[:-2]:
        if line.startswith("# synthetic timings "):
            d = json.loads(line[len("# synthetic timings "):])
            check(d.pop("mode") == ("commit", "abort")[len(timings)])
            check(set(d) == {"drainMs", "archiveAndProofMs", "captureMs", "restoreAndCompareMs",
                             "migrationMs", "frozenMs", "totalMs"})
            check(all(type(x) is int and 0 <= x <= 600000 for x in d.values()))
            timings.append(d)
            check(count == (54, 95)[len(timings)-1])
        else:
            count += 1
            check(line.startswith(f"ok {count} - ") and "#" not in line)
    check(count == 95 and len(timings) == 2)
    return timings


def offline(package, bins):
    args = ["docker", "run", "--rm", "--init", "--pull=never", "--platform=linux/amd64",
            "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
            "--user=postgres", "--tmpfs=/tmp:rw,nosuid,nodev,size=2g,mode=1777",
            "--tmpfs=/var/lib/postgresql/data:rw,nosuid,nodev,size=8m",
            "--mount", f"type=bind,src={package},dst=/qa,readonly",
            "--mount", f"type=bind,src={bins},dst=/qa-bin,readonly",
            "--workdir=/qa", "--entrypoint=/usr/bin/env", IMAGE, "-i",
            "PATH=/qa-bin:/usr/lib/postgresql/17/bin:/usr/bin:/bin", "LC_ALL=C", "LANG=C",
            "/usr/bin/timeout", "-k", "10s", "600s", "/qa-bin/node", "native.cjs", "--isolated", "--postgrest"]
    p = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, timeout=635)
    return validate(p.stdout, p.returncode)


def main():
    global phase
    check(sys.platform == "linux" and os.uname().machine == "x86_64")
    check(os.environ.get("GITHUB_REPOSITORY", "").lower() == "eduardsbor/gym-app")
    check(os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch" and os.environ.get("GITHUB_RUN_ATTEMPT") == "1")
    check(os.environ["PUBLIC_REPO"] == "true" and os.environ["APPROVED_SHA"] == os.environ["GITHUB_SHA"])
    check(call("git", "-C", "lab", "rev-parse", "HEAD").decode().strip() == os.environ["APPROVED_SHA"])
    os.umask(0o022)
    tmp = Path(tempfile.mkdtemp(prefix="pg17-", dir=os.environ["RUNNER_TEMP"]))
    package, bins = tmp / "package", tmp / "bin"
    package.mkdir()
    bins.mkdir()
    phase = "pins"
    base = stage(Path(__file__).parent, Path("pinned"), package)
    print("PASS runtime 14 and inputs 12 incl 7 shared pins", flush=True)
    phase = "upstream"
    assets(base, tmp, bins)
    print("PASS upstream verified and staged", flush=True)
    phase = "offline"
    print("PASS 95, commit and abort timings (ms)", json.dumps(offline(package, bins), sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("BLOCKED or FAIL", phase, file=sys.stderr)
        sys.exit(1)
