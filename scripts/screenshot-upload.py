#!/usr/bin/env python3
"""Upload screenshot(s) to the public `pc-screenshots` R2 bucket and print the
ready-to-paste markdown reference(s). See the screenshot rule in CLAUDE.md.

    scripts/screenshot-upload.py shot.png                # single
    scripts/screenshot-upload.py before.png after.png    # multiple
    scripts/screenshot-upload.py --selftest              # verify SigV4 signing

The printed `![](https://pub-<hash>.r2.dev/<key>)` renders inline in a GitHub PR
(GitHub proxies the public image), so paste it straight into the PR body.
NOTHING is committed to the repo.

Credentials come from the environment — a single-bucket R2 API token (Object
Read & Write on `pc-screenshots` only; R2 has no write-without-read preset),
NEVER a GitHub credential, so a leak is confined to one already-public bucket:
    R2_SCREENSHOTS_ACCESS_KEY_ID
    R2_SCREENSHOTS_SECRET_ACCESS_KEY
    R2_SCREENSHOTS_ACCOUNT_ID          # R2 account id → <id>.r2.cloudflarestorage.com
Optional:
    R2_SCREENSHOTS_BUCKET              # default: pc-screenshots
    R2_SCREENSHOTS_PUBLIC_BASE         # default: the bucket's public r2.dev URL

Objects are content-addressed (sha256 of the bytes), so re-uploading the same
image is idempotent and never duplicates.
"""

import datetime
import hashlib
import hmac
import mimetypes
import os
import ssl
import sys
import urllib.request
import urllib.error

DEFAULT_BUCKET = "pc-screenshots"
DEFAULT_PUBLIC_BASE = "https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev"
CA_BUNDLE = "/root/.ccr/ca-bundle.crt"  # agent-proxy CA when present; ignored otherwise


def _hmac(key, msg):
    return hmac.new(key, msg.encode(), hashlib.sha256).digest()


def _authorization(
    method, canonical_uri, canonical_qs, headers, payload_hash, access_key, secret_key, amzdate, datestamp, region, service
):
    """Core AWS SigV4 signer. Returns (authorization_header, signature_hex)."""
    lower = {k.lower(): v for k, v in headers.items()}
    signed_headers = ";".join(sorted(lower))
    canonical_headers = "".join(f"{k}:{lower[k].strip()}\n" for k in sorted(lower))
    canonical_request = "\n".join(
        [method, canonical_uri, canonical_qs, canonical_headers, signed_headers, payload_hash]
    )
    scope = f"{datestamp}/{region}/{service}/aws4_request"
    string_to_sign = "\n".join(
        ["AWS4-HMAC-SHA256", amzdate, scope, hashlib.sha256(canonical_request.encode()).hexdigest()]
    )
    key = _hmac(("AWS4" + secret_key).encode(), datestamp)
    for part in (region, service, "aws4_request"):
        key = _hmac(key, part)
    signature = hmac.new(key, string_to_sign.encode(), hashlib.sha256).hexdigest()
    authorization = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )
    return authorization, signature


def _selftest():
    """Reproduce the AWS SigV4 'get-vanilla' test-suite vector — a fixed,
    published (key, request) → signature triple. If our signer matches it, the
    SigV4 implementation is correct (independent of any live R2 call)."""
    headers = {"Host": "example.amazonaws.com", "X-Amz-Date": "20150830T123600Z"}
    empty_hash = hashlib.sha256(b"").hexdigest()
    _, sig = _authorization(
        "GET", "/", "", headers, empty_hash,
        access_key="AKIDEXAMPLE",
        secret_key="wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
        amzdate="20150830T123600Z", datestamp="20150830",
        region="us-east-1", service="service",
    )
    expected = "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31"
    if sig == expected:
        print("SigV4 selftest OK")
        return 0
    print(f"SigV4 selftest FAILED\n  got:      {sig}\n  expected: {expected}", file=sys.stderr)
    return 1


def _ssl_context():
    ctx = ssl.create_default_context()
    if os.path.exists(CA_BUNDLE):
        try:
            ctx.load_verify_locations(CA_BUNDLE)
        except Exception:
            pass
    return ctx


def _upload(path, cfg):
    with open(path, "rb") as fh:
        payload = fh.read()
    payload_hash = hashlib.sha256(payload).hexdigest()
    ext = os.path.splitext(path)[1].lower() or ".png"
    key = payload_hash[:32] + ext
    content_type = mimetypes.guess_type(path)[0] or "application/octet-stream"

    host = f"{cfg['account']}.r2.cloudflarestorage.com"
    canonical_uri = f"/{cfg['bucket']}/{key}"
    url = f"https://{host}{canonical_uri}"
    now = datetime.datetime.now(datetime.timezone.utc)
    amzdate = now.strftime("%Y%m%dT%H%M%SZ")
    datestamp = now.strftime("%Y%m%d")

    headers = {
        "Host": host,
        "X-Amz-Content-Sha256": payload_hash,
        "X-Amz-Date": amzdate,
        "Content-Type": content_type,
    }
    authorization, _ = _authorization(
        "PUT", canonical_uri, "", headers, payload_hash,
        cfg["access_key"], cfg["secret_key"], amzdate, datestamp, "auto", "s3",
    )
    headers["Authorization"] = authorization

    req = urllib.request.Request(url, data=payload, method="PUT", headers=headers)
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler(urllib.request.getproxies()),
        urllib.request.HTTPSHandler(context=_ssl_context()),
    )
    try:
        opener.open(req, timeout=120).read()
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")[:500]
        raise SystemExit(f"error: upload of {path} failed ({e.code} {e.reason})\n{body}")
    except urllib.error.URLError as e:
        raise SystemExit(f"error: could not reach R2 endpoint for {path}: {e.reason}")

    return f"{cfg['public_base'].rstrip('/')}/{key}"


def main(argv):
    if "--selftest" in argv:
        return _selftest()
    files = [a for a in argv if not a.startswith("-")]
    if not files:
        print("usage: scripts/screenshot-upload.py <image> [image ...]", file=sys.stderr)
        return 2

    missing = [v for v in ("R2_SCREENSHOTS_ACCESS_KEY_ID", "R2_SCREENSHOTS_SECRET_ACCESS_KEY", "R2_SCREENSHOTS_ACCOUNT_ID") if not os.environ.get(v)]
    if missing:
        print(
            "error: missing required env var(s): " + ", ".join(missing) + "\n"
            "These come from a pc-screenshots-only R2 API token (Object R&W) — see the\n"
            "screenshot rule in CLAUDE.md. (Local runs: export them; CI: an env secret.)",
            file=sys.stderr,
        )
        return 1

    cfg = {
        "access_key": os.environ["R2_SCREENSHOTS_ACCESS_KEY_ID"],
        "secret_key": os.environ["R2_SCREENSHOTS_SECRET_ACCESS_KEY"],
        "account": os.environ["R2_SCREENSHOTS_ACCOUNT_ID"],
        "bucket": os.environ.get("R2_SCREENSHOTS_BUCKET", DEFAULT_BUCKET),
        "public_base": os.environ.get("R2_SCREENSHOTS_PUBLIC_BASE", DEFAULT_PUBLIC_BASE),
    }
    for path in files:
        if not os.path.isfile(path):
            print(f"error: no such file: {path}", file=sys.stderr)
            return 1
        print(f"![]({_upload(path, cfg)})")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
