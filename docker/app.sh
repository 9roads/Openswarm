#!/bin/sh
set -eu

# Persist only this container's development key. Never read the host's .env.
umask 077
cp .env.example .env
if [ ! -s tmp/app-key ]; then
  node ace generate:key
  grep '^APP_KEY=.' .env > tmp/app-key.new
  mv tmp/app-key.new tmp/app-key
else
  sed -i '/^APP_KEY=/ {
    r tmp/app-key
    d
  }' .env
fi
node ace codegen
node ace migration:run
node ace db:seed
exec node ace serve --hmr
