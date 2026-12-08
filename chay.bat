@echo off
chcp 65001 >nul
cd /d "%~dp0"
title TONG KHO Keng BBQ - dang chay (khong tat cua so nay)
rem Dia chi web dat hang tren internet (Cloudflare), dung cho ma QR
if not defined SHOP_URL set SHOP_URL=https://orderkeng.kengbbq-hello.workers.dev
if not exist node_modules call npm install
call npm start
pause
