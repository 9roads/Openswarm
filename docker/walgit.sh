#!/bin/sh
set -eu

s3() {
  curl -sS --aws-sigv4 'aws:amz:us-east-1:s3' -u "$AWS_ACCESS_KEY_ID:$AWS_SECRET_ACCESS_KEY" "$@"
}
bucket=http://rustfs:9000/openswarm-git
case "$(s3 -I -o /dev/null -w '%{http_code}' "$bucket")" in
  200) ;;
  404) s3 -f -X PUT "$bucket" ;;
  *) echo 'Cannot check WalGit bucket' >&2; exit 1 ;;
esac

rm -f /tmp/seeded
walgit serve &
server=$!
trap 'kill -TERM "$server"; wait "$server"' TERM INT
curl -fsS --retry 30 --retry-connrefused --retry-delay 1 http://127.0.0.1:8080/readyz

# A failed lookup must never be treated as an empty repository.
case "$(s3 -I -o /dev/null -w '%{http_code}' "$bucket/repos/openswarm/tracklets/manifest.pb")" in
  200) ;;
  404)
    work=$(mktemp -d)
    git init -q -b main "$work"
    cp /seed/README.md "$work/"
    git -C "$work" add README.md
    export GIT_AUTHOR_DATE=2026-12-17T00:00:00Z GIT_COMMITTER_DATE=2026-12-17T00:00:00Z
    git -C "$work" -c user.name=OpenSwarm -c user.email=seed@example.invalid commit -qm 'Seed Tracklets'
    git -C "$work" -c "http.extraHeader=Authorization: Bearer $WALGIT_LOCAL_TOKEN" \
      push http://127.0.0.1:8080/openswarm/tracklets.git main
    rm -rf "$work"
    ;;
  *) echo 'Cannot check Tracklets manifest' >&2; exit 1 ;;
esac
git ls-remote --exit-code http://127.0.0.1:8080/openswarm/tracklets.git refs/heads/main
touch /tmp/seeded
wait "$server"
