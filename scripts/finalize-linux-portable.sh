#!/usr/bin/env bash
set -Eeuo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../releases"
name=Intelligent-VMS-review-20261203-portable-r3-linux
[[ -f $name/LINUX-VALIDATION.md && -f $name/images.tar && ! -e $name.tar && ! -e $name/SHA256SUMS ]]
cd "$name"
chmod 755 ./*.sh
find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
# The manifest uses package-relative paths without a leading ./.
sed -i 's@  \./@  @' SHA256SUMS
sha256sum -c SHA256SUMS >/dev/null
cd ..
tar --mode='u+rwX,go+rX,go-w' -cf "$name.tar" "$name"
sha256sum "$name.tar" > "$name.tar.sha256"
tar -tvf "$name.tar" | grep '\.sh$'
