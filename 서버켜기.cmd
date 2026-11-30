@echo off
rem 프론티어 식스 서버를 켭니다. 더블클릭으로 실행. 끄려면 Ctrl+C 또는 창 닫기.
chcp 65001 > nul
title 프론티어 식스 서버
cd /d "%~dp0"

where node > nul 2>&1
if errorlevel 1 (
  echo Node.js가 설치되어 있지 않습니다. https://nodejs.org 에서 설치한 뒤 다시 실행하세요.
  pause
  exit /b 1
)

if not exist node_modules (
  echo 처음 실행이라 필요한 패키지를 설치합니다...
  call npm install --omit=dev
  if errorlevel 1 (
    echo 패키지 설치에 실패했습니다.
    pause
    exit /b 1
  )
)

echo 끄려면 이 창에서 Ctrl+C 를 누르거나 창을 닫으세요.
echo.
node server/index.js
echo.
echo 서버가 종료되었습니다.
pause
