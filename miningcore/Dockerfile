# Miningcore for the Rogue pool - multi-arch (linux/arm64 + linux/amd64), identical to the Orin primary build.
# Source pinned to blackmennewstyle/miningcore 4b628c1 (Jun 2025). Slim portable libmultihash (Equihash only),
# plus the Rogue patches:
#   - username auth (stratum login = account.worker, checked against the portal)
#   - r2 / NU7: ZEC jobs use Zebra's getblocktemplate coinbase (v5/v6) + header roots verbatim, the pool reward is read
#     from the coinbase outputs, and every new block is preflighted with Zebra's block-proposal mode.
#   - r3: the Zcash z-address startup check only applies when the pool's Miningcore payment processing is enabled
#     (fixes the "Pool z-address is not configured" crash loop when payouts are done by the Rogue signer).
# Image tag: 4b628c1-r3.  Tests: docker build --target test .
FROM mcr.microsoft.com/dotnet/sdk:6.0-jammy AS builder
# NuGet restores hang on hosts with a slow/broken IPv6 path (seen on Orin); IPv4 only for the build.
ENV DOTNET_SYSTEM_NET_DISABLEIPV6=1 NUGET_ENABLE_LEGACY_CSPROJ_PACK=false
ARG MININGCORE_REPO=https://github.com/blackmennewstyle/miningcore
ARG MININGCORE_COMMIT=4b628c1c8e580d64fa4f07ff437304a2edcfdf4e
RUN apt-get update && apt-get -y install git build-essential pkg-config libssl-dev libboost-dev libsodium-dev libzmq3-dev python3 && rm -rf /var/lib/apt/lists/*
RUN git clone "$MININGCORE_REPO" /app && cd /app && git checkout "$MININGCORE_COMMIT"
COPY native/build-libs-portable.sh /app/src/Miningcore/build-libs-linux.sh
COPY native/exports_equihash.cpp native/Makefile.equihash /app/src/Native/libmultihash/
COPY rogue/RoguePortalAuth.cs /app/src/Miningcore/Blockchain/Equihash/RoguePortalAuth.cs
COPY rogue/RogueZebraEquihashJob.cs /app/src/Miningcore/Blockchain/Equihash/RogueZebraEquihashJob.cs
COPY rogue/apply_patch.py rogue/apply_nu7_patch.py /tmp/
RUN python3 /tmp/apply_patch.py /app/src/Miningcore/Blockchain/Equihash/EquihashPool.cs && python3 /tmp/apply_nu7_patch.py /app/src/Miningcore
WORKDIR /app/src/Miningcore
RUN dotnet publish -c Release --framework net6.0 -o /app/build && test -f /app/build/libmultihash.so

# Regression tests against real post-NU7 mainnet blocks (not part of the runtime image)
FROM builder AS test
COPY rogue/tests/ /app/src/Miningcore.Tests/Blockchain/Equihash/
WORKDIR /app/src/Miningcore.Tests
RUN dotnet build -c Release && cp /app/build/libmultihash.so bin/Release/net6.0/ && \
    dotnet test -c Release --no-build --filter "FullyQualifiedName~Rogue" --logger "console;verbosity=normal"

FROM mcr.microsoft.com/dotnet/aspnet:6.0-jammy
LABEL org.opencontainers.image.version="4b628c1-r3" org.opencontainers.image.description="Rogue Miningcore (Zebra/NU7 coinbase)"
RUN apt-get update && apt-get install -y libzmq5 libsodium23 curl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=builder /app/build ./
CMD ["./Miningcore", "-c", "config.json"]
