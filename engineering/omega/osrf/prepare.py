"""Assemble a private V20.4 pair from two clean, pinned source revisions."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
sys.path[:0] = [str(ROOT / "CLI"), str(ROOT / "SDK")]
import check
import build


def assemble(frame, adapter, output):
    """Read Git objects only from the two supplied repositories."""
    os.umask(0o077)
    os.environ["GIT_NO_REPLACE_OBJECTS"] = "1"
    os.environ["GIT_ALLOW_PROTOCOL"] = ""
    sources = {"frame-9": frame.resolve(), "kratt-prime": adapter.resolve()}
    dest = output.absolute()
    if dest.resolve() != dest or any(dest.is_relative_to(p) for p in (*sources.values(), ROOT.parents[2])):
        raise ValueError("OUTPUT_MUST_BE_OUTSIDE_REPOSITORIES")
    lock = check.bounded(ROOT / "RUNTIME_CONFIG/inputs.lock.json")
    check.must(check.sha(lock) == check.LOCK)
    pinned = check.decode(lock)
    for name, digest in pinned.items():
        check.must(check.sha(check.bounded(ROOT / name)) == digest)
    expected = check.decode(check.bounded(ROOT / "BUILD_EVIDENCE/build-A.json"))
    for name, repo in sources.items():
        rev = subprocess.check_output(
            ["git", "-C", repo, "rev-parse", "HEAD", "HEAD^{tree}"], text=True, timeout=10
        ).splitlines()
        if rev != [expected[name]["source_commit"], expected[name]["source_tree"]]:
            raise ValueError("SOURCE_MISMATCH " + name)

    dest.mkdir(mode=0o700)
    try:
        for name in (*pinned, "RUNTIME_CONFIG/inputs.lock.json", "CLI/check.py",
                     "SDK/test_pair.py", "PRODUCT_INTERFACE/measure.mjs",
                     "PRODUCT_INTERFACE/measure.test.mjs"):
            path = dest / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(check.bounded(ROOT / name))
        for name, repo in sources.items():
            record = build.build(repo, name, dest / "NATIVE_RUNTIME/components")
            if record != expected[name]:
                raise ValueError("ARTIFACT_MISMATCH " + name)
        observer = check.bounded(sources["kratt-prime"] / "packages/kratt-core/src/runtime-observatory.mjs")
        check.must(check.sha(observer) == "ee2966431313d41051941128fa43907f34214a9f0364ccda3344778a3c3abeed")
        (dest / "PRODUCT_INTERFACE/runtime-observatory.mjs").write_bytes(observer)
        check.validate(dest)
    except BaseException:
        shutil.rmtree(dest)
        raise
    print(json.dumps({name: record["artifact_sha256"] for name, record in expected.items()}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("frame", "adapter", "output"):
        parser.add_argument("--" + flag, type=Path, required=True)
    assemble(**vars(parser.parse_args()))
