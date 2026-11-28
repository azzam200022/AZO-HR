#!/usr/bin/env python3
"""Configure versionCode and release signing for the generated Capacitor project."""
import os
import re
from pathlib import Path

manifest_file = Path("android/app/src/main/AndroidManifest.xml")
manifest = manifest_file.read_text(encoding="utf-8")
for permission in (
    "android.permission.CAMERA",
    "android.permission.ACCESS_COARSE_LOCATION",
    "android.permission.ACCESS_FINE_LOCATION",
    "android.permission.POST_NOTIFICATIONS",
    "android.permission.FOREGROUND_SERVICE",
    "android.permission.FOREGROUND_SERVICE_LOCATION",
):
    declaration = f'<uses-permission android:name="{permission}"'
    if declaration not in manifest:
        application_index = manifest.find("<application")
        if application_index < 0:
            raise SystemExit("Could not locate the Android application element")
        manifest = (
            manifest[:application_index]
            + f'    <uses-permission android:name="{permission}" />\n'
            + manifest[application_index:]
        )

# Google Play restricts exact alarms to alarm/calendar apps; AZO shows notifications immediately.
if 'xmlns:tools=' not in manifest:
    manifest = manifest.replace(
        "<manifest ", '<manifest xmlns:tools="http://schemas.android.com/tools" ', 1
    )
removal = '<uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" tools:node="remove" />'
if removal not in manifest:
    application_index = manifest.find("<application")
    manifest = manifest[:application_index] + f"    {removal}\n" + manifest[application_index:]

service_declaration = (
    '<service android:name="com.azzam200022.azo.BackgroundLocationService" '
    'android:exported="false" android:foregroundServiceType="location" />'
)
if service_declaration not in manifest:
    if "</application>" not in manifest:
        raise SystemExit("Could not locate the closing Android application tag")
    manifest = manifest.replace(
        "</application>",
        f"        {service_declaration}\n    </application>",
        1,
    )
barcode_scanner_metadata = (
    '<meta-data android:name="com.google.mlkit.vision.DEPENDENCIES" '
    'android:value="barcode_ui" />'
)
if barcode_scanner_metadata not in manifest:
    if "</application>" not in manifest:
        raise SystemExit("Could not locate the closing Android application tag")
    manifest = manifest.replace(
        "</application>",
        f"        {barcode_scanner_metadata}\n    </application>",
        1,
    )

manifest_file.write_text(manifest, encoding="utf-8")

variables_file = Path("android/variables.gradle")
variables = variables_file.read_text(encoding="utf-8")
for sdk_name in ("compileSdkVersion", "targetSdkVersion"):
    variables, sdk_count = re.subn(
        rf"(?m)^([ \t]*{sdk_name}[ \t]*=[ \t]*)\d+([ \t]*(?:#.*)?)$",
        rf"\g<1>36\2",
        variables,
        count=1,
    )
    if sdk_count != 1:
        raise SystemExit(f"Could not set {sdk_name} to Android API 36")
variables_file.write_text(variables, encoding="utf-8")

gradle_file = Path("android/app/build.gradle")
text = gradle_file.read_text(encoding="utf-8")
run_id = os.environ.get("GITHUB_RUN_ID", "")
if not run_id.isdigit() or int(run_id) < 1:
    raise SystemExit("GITHUB_RUN_ID must be a positive integer")
version_code = int(run_id) % 2_000_000_000
if version_code < 1:
    raise SystemExit("Could not derive a valid Android versionCode from GITHUB_RUN_ID")

run_number = os.environ.get("GITHUB_RUN_NUMBER", "")
if not run_number.isdigit() or int(run_number) < 1:
    raise SystemExit("GITHUB_RUN_NUMBER must be a positive integer")

text, code_count = re.subn(
    r"(?m)^(\s*versionCode)\s+1\s*$",
    lambda match: f"{match.group(1)} {version_code}",
    text,
    count=1,
)
if code_count != 1:
    raise SystemExit("Could not set Android versionCode in app/build.gradle")

ref = os.environ.get("GITHUB_REF", "")
ref_name = os.environ.get("GITHUB_REF_NAME", "")
if ref.startswith("refs/tags/v"):
    version_name = re.sub(r"[^A-Za-z0-9._+-]", "-", ref_name)
else:
    version_name = f"0.0.{run_number}"
text, name_count = re.subn(
    r'(?m)^(\s*versionName)\s+"[^"]+"\s*$',
    lambda match: f'{match.group(1)} "{version_name}"',
    text,
    count=1,
)
if name_count != 1:
    raise SystemExit("Could not set Android versionName in app/build.gradle")

needle = "    buildTypes {\n        release {\n"
replacement = """    signingConfigs {
        release {
            storeFile = file(System.getenv("ANDROID_KEYSTORE_FILE") ?: "release-keystore.jks")
            storePassword = (System.getenv("ANDROID_KEYSTORE_PASSWORD") ?: "")
            keyAlias = (System.getenv("ANDROID_KEY_ALIAS") ?: "")
            keyPassword = (System.getenv("ANDROID_KEY_PASSWORD") ?: "")
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.release
"""
if needle not in text:
    raise SystemExit("Could not locate the Android release build type")
text = text.replace(needle, replacement, 1)
gradle_file.write_text(text, encoding="utf-8")
print(f"Configured Android versionCode={version_code}, versionName={version_name}")
