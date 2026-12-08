#!/bin/sh
# portable replacement for build-libs-linux.sh: only the Equihash part of libmultihash.
set -e
OutDir=$1
(cd ../Native/libmultihash && make -f Makefile.equihash clean && make -f Makefile.equihash -j"$(nproc)")
mv ../Native/libmultihash/libmultihash.so "$OutDir"
