@echo off
title APL 2026 - Backend Services Starter
echo ========================================================
echo   APL 2026 Betting App - Database ^& Backend Launcher
echo ========================================================

echo [1/3] Starting PostgreSQL Database Engine on port 5433...
start "PostgreSQL-APL" /B "C:\Program Files\PostgreSQL\19\bin\postgres.exe" -D ".\pgdata" -p 5433
timeout /t 2 /nobreak >nul

echo [2/3] Initializing and Seeding Database...
call node db/seed.js

echo [3/3] Starting Node/Express Backend Server on port 5000...
node server.js
