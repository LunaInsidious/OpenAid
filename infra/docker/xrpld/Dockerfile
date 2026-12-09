# xrpld from the XRPL Foundation's official apt repository (the same package the xrpl-up sandbox uses).
# Published for amd64 only; compose pins the platform.
FROM ubuntu:22.04
ARG VERSION=3.4.1-2
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && echo "deb [trusted=yes] https://packages.xrplf.org/repository/deb-stable any main" > /etc/apt/sources.list.d/xrplf.list \
 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends -o Dpkg::Options::=--force-confold "xrpld=${VERSION}" \
 && rm -rf /var/lib/apt/lists/* \
 && ln -sf /dev/stdout /var/log/xrpld/debug.log
COPY rippled.cfg validators.txt /config/
EXPOSE 6006
ENTRYPOINT ["/usr/bin/xrpld"]
# -a: standalone (no peers, no consensus); --start: fresh genesis ledger with the configured amendments.
CMD ["-a", "--start", "--conf", "/config/rippled.cfg"]
