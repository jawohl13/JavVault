@echo off
rem Makes JavVault.exe again after a change to JavVault.cs. Needs nothing but Windows.
cd /d "%~dp0"
"%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /codepage:65001 /target:winexe /optimize /warnaserror /out:..\JavVault.exe /win32icon:JavVault.ico /win32manifest:JavVault.manifest /resource:JavVault.ico,JavVault.ico /reference:System.dll,System.Drawing.dll,System.Windows.Forms.dll JavVault.cs
