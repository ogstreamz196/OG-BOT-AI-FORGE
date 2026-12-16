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
call :get "%HF%/Comfy-Org/z_image_turbo/resolve/main/split_files/diffusion_models/z_image_turbo_bf16.safetensors" "diffusion_models" "z_image_turbo_bf16.safetensors"
call :get "%HF%/Comfy-Org/z_image_turbo/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors" "text_encoders" "qwen_3_4b.safetensors"
call :get "%HF%/Comfy-Org/z_image_turbo/resolve/main/split_files/vae/ae.safetensors" "vae" "ae.safetensors"
if not "%ALL%"=="2" goto done
echo  --- SDXL ---
call :get "%HF%/stabilityai/stable-diffusion-xl-base-1.0/resolve/main/sd_xl_base_1.0.safetensors" "checkpoints" "sd_xl_base_1.0.safetensors"
echo  --- Flux schnell (uses the same ae.safetensors) ---
call :get "%HF%/comfyanonymous/flux_text_encoders/resolve/main/clip_l.safetensors" "text_encoders" "clip_l.safetensors"
call :get "%HF%/comfyanonymous/flux_text_encoders/resolve/main/t5xxl_fp8_e4m3fn.safetensors" "text_encoders" "t5xxl_fp8_e4m3fn.safetensors"
call :get "%HF%/black-forest-labs/FLUX.1-schnell/resolve/main/flux1-schnell.safetensors" "diffusion_models" "flux1-schnell.safetensors"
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
REM %1 url  %2 folder  %3 file name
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
move /y "%M%\%~2\%~3.part" "%M%\%~2\%~3" >nul
echo  done  %~2\%~3
exit /b 0
