@echo off
chcp 65001 >nul
title Acik Uclu Sinav Degerlendirme Sistemi (Hafif GUI)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [HATA] Node.js bulunamadi. Lutfen Node.js kurulu oldugundan emin olunuz.
  pause
  exit /b 1
)
echo Sinav Degerlendirme Sistemi (Vision + RAG) baslatiliyor...
node server.js --gui
if errorlevel 1 (
  echo [HATA] Uygulama beklenmeyen bir hata ile kapandi.
  pause
)
