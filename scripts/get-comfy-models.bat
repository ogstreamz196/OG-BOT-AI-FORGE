@echo off
REM ============================================================
REM  get-comfy-models.bat : OFFLINE FORGE image models, one click.
REM  Finds the drive (the one this is on, or any drive with
REM  OFFLINE AI\ComfyUI_windows_portable), then downloads each
REM  missing model file straight into the right ComfyUI folder.
REM  Files already there are skipped; a cut-off download resumes.
REM ============================================================
setlocal
title OFFLINE FORGE image models
set "REL=OFFLINE AI\ComfyUI_windows_portable\ComfyUI\models"
set "D="
set "M="
set "AUTO="
REM A models folder given (the new Pocket 4 home downloads with no window): Z-Image Turbo, no pause.
if not "%~1"=="" set "M=%~1"
if defined M set "AUTO=1"
if defined M goto picked
if exist "%~d0\%REL%\" set "D=%~d0"
for %%L in (D E F G H I J K L M N O P Q R S T U V W X Y Z C) do if not defined D if exist "%%L:\%REL%\" set "D=%%L:"
if defined D goto found
echo  Couldn't find ComfyUI on any drive (looked for \%REL%).
echo  Plug in the OG-BOT drive and run this again.
pause
exit /b 1
:found
set "M=%D%\%REL%"
:picked
set "HF=https://huggingface.co"
echo.
echo  ComfyUI models folder: %M%
echo.
echo  Z = Z-Image Turbo only (about 20 GB, the fastest to start with)
echo  A = everything: Z-Image Turbo, SDXL (7 GB) and Flux schnell (about 29 GB)
set "ALL=1"
if defined AUTO goto chosen
choice /c ZA /n /t 30 /d Z /m "  Which set? [Z/A] (Z in 30 s): "
set "ALL=%errorlevel%"
:chosen
echo.
echo  --- Z-Image Turbo ---
call :get "%HF%/Comfy-Org/Z-Image-Turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/diffusion_models/z_image_turbo_bf16.safetensors" "diffusion_models" "z_image_turbo_bf16.safetensors" "2407613050b809ffdff18a4ac99af83ea6b95443ecebdf80e064a79c825574a6"
call :get "%HF%/Comfy-Org/Z-Image-Turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/text_encoders/qwen_3_4b.safetensors" "text_encoders" "qwen_3_4b.safetensors" "6c671498573ac2f7a5501502ccce8d2b08ea6ca2f661c458e708f36b36edfc5a"
call :get "%HF%/Comfy-Org/Z-Image-Turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/vae/ae.safetensors" "vae" "ae.safetensors" "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38"
if not "%ALL%"=="2" goto done
echo  --- SDXL ---
call :get "%HF%/stabilityai/stable-diffusion-xl-base-1.0/resolve/462165984030d82259a11f4367a4eed129e94a7b/sd_xl_base_1.0.safetensors" "checkpoints" "sd_xl_base_1.0.safetensors" "31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b"
echo  --- Flux schnell (uses the same ae.safetensors) ---
call :get "%HF%/comfyanonymous/flux_text_encoders/resolve/6af2a98e3f615bdfa612fbd85da93d1ed5f69ef5/clip_l.safetensors" "text_encoders" "clip_l.safetensors" "660c6f5b1abae9dc498ac2d21e1347d2abdb0cf6c0c0c8576cd796491d9a6cdd"
call :get "%HF%/comfyanonymous/flux_text_encoders/resolve/6af2a98e3f615bdfa612fbd85da93d1ed5f69ef5/t5xxl_fp8_e4m3fn.safetensors" "text_encoders" "t5xxl_fp8_e4m3fn.safetensors" "7d330da4816157540d6bb7838bf63a0f02f573fc48ca4d8de34bb0cbfd514f09"
call :get "%HF%/black-forest-labs/FLUX.1-schnell/resolve/169573f54945f633efbe126a40a5676b4228363c/flux1-schnell.safetensors" "diffusion_models" "flux1-schnell.safetensors"
:done
echo.
if defined FAILED (
  echo  Some files didn't download:%FAILED%
  echo  Run this again to retry; finished files are skipped and partial ones resume.
) else (
  echo  All done. In OFFLINE FORGE press Retry in Image Studio.
)
echo.
if not defined AUTO pause
exit /b 0

:get
REM %1 url (a pinned revision, kit 1.9.30)  %2 folder  %3 file name  %4 SHA-256 (optional)
if not exist "%M%\%~2" mkdir "%M%\%~2"
if exist "%M%\%~2\%~3" (
  echo  have  %~2\%~3
  exit /b 0
)
echo  get   %~2\%~3 ...
curl.exe -L --fail --retry 5 --retry-delay 5 -C - -o "%M%\%~2\%~3.part" "%~1"
if errorlevel 1 (
  echo  FAILED %~3
  set "FAILED=%FAILED% %~3"
  exit /b 0
)
REM Kit 1.9.30: a file with a known checksum is checked before it is used; a wrong one is thrown away.
if "%~4"=="" goto keep
set "H="
for /f "skip=1 delims=" %%h in ('certutil -hashfile "%M%\%~2\%~3.part" SHA256') do if not defined H set "H=%%h"
set "H=%H: =%"
if /i "%H%"=="%~4" goto keep
echo  BAD CHECKSUM %~3 (thrown away, try again)
del "%M%\%~2\%~3.part"
set "FAILED=%FAILED% %~3"
exit /b 0
:keep
move /y "%M%\%~2\%~3.part" "%M%\%~2\%~3" >nul
echo  done  %~2\%~3
exit /b 0
