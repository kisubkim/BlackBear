#!/bin/sh
# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# Installs the Blackbear CLI shipped in the VS Code extension (ADR 0041): unpacks
# the release tar.gz into a temporary folder and runs its own install.sh (per user).
# Usage: install-core.sh <archive> <install dir>
set -eu

ARCHIVE=$1
DIR=$2
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
tar -xzf "$ARCHIVE" -C "$WORK"
PKG=$(find "$WORK" -mindepth 1 -maxdepth 1 -type d | head -n 1)
BLACKBEAR_INSTALL_DIR=$DIR sh "$PKG/install.sh"
