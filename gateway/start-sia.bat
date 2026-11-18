@echo off
rem Passerelle Kasette avec hebergement Sia : le mot de passe de renterd est demande ici,
rem garde en memoire le temps de la session, jamais ecrit sur le disque.
title Passerelle Kasette (Sia)
cd /d "%~dp0.."
for /f "usebackq delims=" %%p in (`powershell -NoProfile -Command "$s = Read-Host -AsSecureString 'Mot de passe renterd'; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))"`) do set "RENTERD_PASSWORD=%%p"
rem Sites allowed to talk to the gateway (the site in dev and in preview).
if not defined KASETTE_ORIGINS set "KASETTE_ORIGINS=http://localhost:3100,http://127.0.0.1:3100,http://localhost:3000,http://127.0.0.1:3000"
node gateway\server.mjs
pause
