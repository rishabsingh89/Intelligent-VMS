FROM postgres:18-alpine3.23@sha256:339a86bf416979bb4d3d2e30a1f9e096e7302564faff4151b804cf53463059d5
# Both upstream launchers drop privileges. docker-enforce-initdb.sh is a symlink
# to docker-ensure-initdb.sh, so patch the target rather than replacing that link.
# https://github.com/docker-library/postgres/blob/master/docker-ensure-initdb.sh
# Removing gosu here does not remove it from the inherited image layers.
RUN apk upgrade --no-cache \
    && apk add --no-cache su-exec \
    && for script in /usr/local/bin/docker-entrypoint.sh /usr/local/bin/docker-ensure-initdb.sh; do \
        grep -Fq 'exec gosu postgres "$BASH_SOURCE" "$@"' "$script" \
        && sed -i 's/exec gosu postgres/exec su-exec postgres/' "$script" \
        && grep -Fq 'exec su-exec postgres "$BASH_SOURCE" "$@"' "$script" \
        && ! grep -w gosu "$script" || exit 1; \
    done \
    && rm /usr/local/bin/gosu \
    && test "$(su-exec postgres id -u)" = "$(id -u postgres)" \
    && test "$(su-exec postgres id -g)" = "$(id -g postgres)" \
    && ! command -v gosu
