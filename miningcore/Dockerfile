# Miningcore for the Rogue pool - multi-arch (linux/arm64 + linux/amd64), identical to the Orin primary build.
# Source pinned to blackmennewstyle/miningcore 4b628c1 (Jun 2025). Slim portable libmultihash (Equihash only),
# plus the Rogue username-auth patch (stratum login = account.worker, checked against the portal).
FROM mcr.microsoft.com/dotnet/sdk:6.0-jammy AS builder
ARG MININGCORE_REPO=https://github.com/blackmennewstyle/miningcore
ARG MININGCORE_COMMIT=4b628c1e8e580d64fa4f07ff437304a2edcfdf4e
RUN apt-get update && apt-get -y install git build-essential pkg-config libssl-dev libboost-dev libsodium-dev libzmq3-dev python3 && rm -rf /var/lib/apt/lists/*
RUN git clone "$MININGCORE_REPO" /app && cd /app && git checkout "$MININGCORE_COMMIT"
COPY native/build-libs-portable.sh /app/src/Miningcore/build-libs-linux.sh
COPY native/exports_equihash.cpp native/Makefile.equihash /app/src/Native/libmultihash/
COPY rogue/RoguePortalAuth.cs /app/src/Miningcore/Blockchain/Equihash/RoguePortalAuth.cs
COPY rogue/apply_patch.py /tmp/apply_patch.py
RUN python3 /tmp/apply_patch.py /app/src/Miningcore/Blockchain/Equihash/EquihashPool.cs
WORKDIR /app/src/Miningcore
RUN dotnet publish -c Release --framework net6.0 -o /app/build && test -f /app/build/libmultihash.so

FROM mcr.microsoft.com/dotnet/aspnet:6.0-jammy
RUN apt-get update && apt-get install -y libzmq5 libsodium23 curl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=builder /app/build ./
CMD ["./Miningcore", "-c", "config.json"]
