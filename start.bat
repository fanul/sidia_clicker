@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title SIDIA Dashboard

rem ============================================================
rem  SIDIA Dashboard - start
rem  Usage:  start.bat              -> start dashboard only
rem          start.bat run          -> start dashboard + run automation
rem          start.bat run headless -> same, browser hidden
rem  Port is read from PORT in .env (default 3333)
rem ============================================================

set "APP_PORT=3333"
if exist ".env" (
    for /f "usebackq tokens=1,* delims==" %%a in (".env") do (
        if /i "%%a"=="PORT" set "APP_PORT=%%b"
    )
)
set "APP_PORT=%APP_PORT: =%"
set "PORT=%APP_PORT%"

rem --- 1. Pengecekan Node.js ---
where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js tidak ditemukan. Install dari https://nodejs.org lalu jalankan ulang.
    pause
    exit /b 1
)

rem --- 2. Pengecekan dan Penginstallan Modul / Dependencies Node.js ---
set "NEED_INSTALL=0"
if not exist "node_modules\" set "NEED_INSTALL=1"
if not exist "node_modules\sqlite-vec\" set "NEED_INSTALL=1"
if not exist "node_modules\chart.js\" set "NEED_INSTALL=1"
if not exist "node_modules\puppeteer\" set "NEED_INSTALL=1"

if "%NEED_INSTALL%"=="0" (
    node -e "require('sqlite-vec'); require('chart.js'); require('dotenv'); require('./browser');" >nul 2>&1
    if errorlevel 1 set "NEED_INSTALL=1"
)

if "%NEED_INSTALL%"=="1" (
    echo [INFO] Dependencies belum lengkap atau belum terinstall. Menginstall dependencies...
    call npm install
    if errorlevel 1 (
        echo [ERROR] npm install gagal. Periksa koneksi internet atau hak akses.
        pause
        exit /b 1
    )
)

rem --- 3. Inisialisasi Environment (.env) ---
if not exist ".env" (
    if exist ".env.example" (
        copy /y ".env.example" ".env" >nul
        echo [INFO] File .env dibuat dari .env.example.
        echo [INFO] Isi SIDIA_USERNAME dan SIDIA_PASSWORD di .env sebelum menjalankan automation.
    )
)

rem --- 4. Migrasi Database (Alembic Python + SQLite-Vec) ---
if not exist "data" mkdir "data"
if not exist "data\pdfs" mkdir "data\pdfs"
if not exist "data\sessions" mkdir "data\sessions"

set "PY_EXE="
if exist ".venv\Scripts\python.exe" (
    set "PY_EXE=.venv\Scripts\python.exe"
) else (
    where python >nul 2>&1
    if not errorlevel 1 (
        echo [INFO] Menyiapkan Python virtual environment ^(.venv^) untuk Alembic & PDF Worker...
        python -m venv .venv
        if exist ".venv\Scripts\python.exe" (
            set "PY_EXE=.venv\Scripts\python.exe"
            echo [INFO] Menginstall Python dependencies ^(alembic, sqlalchemy, pymupdf, pypdf^)...
            ".venv\Scripts\python.exe" -m pip install --quiet --upgrade pip
            ".venv\Scripts\python.exe" -m pip install --quiet -r python\requirements.txt
        )
    )
)

if defined PY_EXE (
    echo [INFO] Menjalankan Alembic database upgrade ^(alembic upgrade head^)...
    "%PY_EXE%" -m alembic upgrade head
    if errorlevel 1 (
        echo [WARN] Alembic upgrade mengalami kendala, memastikan dependencies terpasang...
        "%PY_EXE%" -m pip install --quiet -r python\requirements.txt
        "%PY_EXE%" -m alembic upgrade head
    )
) else (
    echo [WARN] Python tidak ditemukan. Melewati Alembic upgrade dan menggunakan Node SQLite migrator.
)

echo [INFO] Memeriksa dan menjalankan migrasi database SQLite + sqlite-vec...
node scripts\migrate.js
if errorlevel 1 (
    echo [ERROR] Migrasi database gagal. Periksa konfigurasi SQLite atau file scripts\migrate.js.
    pause
    exit /b 1
)

rem --- 5. Pengecekan Port Server ---
netstat -ano | findstr /R /C:":%APP_PORT% .*LISTENING" >nul
if not errorlevel 1 (
    echo [INFO] Dashboard sudah berjalan di port %APP_PORT%.
    start "" "http://localhost:%APP_PORT%"
    exit /b 0
)

rem --- 6. Menjalankan Dashboard Server ---
set "SERVER_ARGS="
if /i "%~1"=="run" set "SERVER_ARGS=--autorun"
if /i "%~2"=="headless" set "SERVER_ARGS=%SERVER_ARGS% --headless"

echo [INFO] Menjalankan dashboard di http://localhost:%APP_PORT% ...
start "SIDIA Dashboard Server" /min cmd /c "node server.js %SERVER_ARGS% >> data\server.log 2>&1"

timeout /t 3 /nobreak >nul
start "" "http://localhost:%APP_PORT%"

echo [OK] Dashboard berjalan. Untuk menghentikan jalankan stop.bat
endlocal
exit /b 0
