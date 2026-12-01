#!/usr/bin/env bash
# Rejoue setup.sql sur une base PostgreSQL 16 locale « tutest » (rôle anon émulé) puis exécute les tests moteur.
set -e
cd "$(dirname "$0")/../.."
node scripts/build-supabase.js >/dev/null
cp supabase/setup.sql /tmp/tu_setup.sql; cp supabase/tests/engine.test.sql /tmp/tu_engine.sql; chmod 644 /tmp/tu_*.sql
P='su postgres -c'
$P "psql -q -c 'drop database if exists tutest'" 2>/dev/null
$P "psql -q -c \"do \\\$\\\$ begin if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if; end \\\$\\\$\"" 
$P "psql -q -c 'create database tutest'"
$P "psql -q -d tutest -c 'create schema extensions' -c 'grant usage on schema extensions to anon'"
$P "psql -q -v ON_ERROR_STOP=1 -d tutest -f /tmp/tu_setup.sql" 
$P "psql -q -d tutest -c \"select tu.set_password('motdepasse-test')\"" >/dev/null
$P "psql -q -t -A -v ON_ERROR_STOP=1 -d tutest -f /tmp/tu_engine.sql"
