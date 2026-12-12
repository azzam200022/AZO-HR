#!/usr/bin/env python3
"""Configure versionCode and release signing for the generated Capacitor project."""

import os
import re
import shutil
import subprocess
from pathlib import Path

# Anchored to main at first-parent count 140 (commit e78c520), where the highest
# published versionCode was 1,805,873,400 and release number was 296.
# Each merge/commit onto main increments first-parent count by 1, so both
# versionCode and release_number advance by exactly +1 per release while
# remaining strictly above all previously uploaded Google Play AABs.
VERSION_CODE_BASE = 1_805_873_260
RELEASE_NUMBER_BASE = 156
MAX_GOOGLE_PLAY_VERSION_CODE = 2_100_000_000


def resolve_build_sequence() -> int:
    override = os.environ.get("ANDROID_BUILD_SEQ", "").strip()
    if override:
        if not override.isdigit() or int(override) < 1:
            raise SystemExit("ANDROID_BUILD_SEQ must be a positive integer")
        return int(override)

    shallow = subprocess.check_output(
        ["git", "rev-parse", "--is-shallow-repository"],
        text=True,
    ).strip()
    if shallow == "true":
        raise SystemExit(
            "Git history is shallow; checkout with fetch-depth: 0 so versionCode increments by 1"
        )

    count_str = subprocess.check_output(
        ["git", "rev-list", "--first-parent", "--count", "HEAD"],
        text=True,
    ).strip()
    if not count_str.isdigit() or int(count_str) < 1:
        raise SystemExit("Could not determine positive git first-parent commit count")
    return int(count_str)


def compute_android_version(seq: int, ref: str = "", ref_name: str = "") -> tuple[int, str, int]:
    if seq < 1:
        raise ValueError("seq must be a positive integer")
    version_code = VERSION_CODE_BASE + seq
    if not (1 <= version_code <= MAX_GOOGLE_PLAY_VERSION_CODE):
        raise ValueError(f"versionCode {version_code} exceeds Google Play bounds")
    release_number = RELEASE_NUMBER_BASE + seq
    if ref.startswith("refs/tags/v") and ref_name:
        version_name = re.sub(r"[^A-Za-z0-9._+-]", "-", ref_name)
    else:
        version_name = f"0.0.{release_number}"
    return version_code, version_name, release_number


def main() -> None:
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

    seq = resolve_build_sequence()
    version_code, version_name, release_number = compute_android_version(
        seq,
        ref=os.environ.get("GITHUB_REF", ""),
        ref_name=os.environ.get("GITHUB_REF_NAME", ""),
    )

    text, code_count = re.subn(
        r"(?m)^(\s*versionCode)\s+1\s*$",
        lambda match: f"{match.group(1)} {version_code}",
        text,
        count=1,
    )
    if code_count != 1:
        raise SystemExit("Could not set Android versionCode in app/build.gradle")

    text, name_count = re.subn(
        r'(?m)^([ \t]*versionName)\s+"[^"]+"\s*$',
        lambda match: (
            f'{match.group(1)} "{version_name}"\n'
            f'        ndk {{\n'
            f'            abiFilters "arm64-v8a", "armeabi-v7a"\n'
            f'        }}'
        ),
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

    # Strip large ML weights (loaded over HTTPS on Android and HTTP-cached) and web-only PWA files
    # from the bundled Capacitor assets so APK/AAB stays lean and DEX share remains well above 25%.
    public_assets = Path("android/app/src/main/assets/public")
    if public_assets.is_dir():
        models_dir = public_assets / "models"
        if models_dir.is_dir():
            shutil.rmtree(models_dir)
        for web_only in (
            "pwa-192.png",
            "pwa-512.png",
            "apple-touch-icon.png",
            "sw.js",
            "manifest.webmanifest",
            "favicon.ico",
            "favicon-16x16.png",
            "favicon-32x32.png",
        ):
            target = public_assets / web_only
            if target.is_file():
                target.unlink()

    github_output = os.environ.get("GITHUB_OUTPUT", "").strip()
    if github_output:
        with open(github_output, "a", encoding="utf-8") as out:
            out.write(f"version_code={version_code}\n")
            out.write(f"version_name={version_name}\n")
            out.write(f"release_number={release_number}\n")

    print(
        f"Configured Android versionCode={version_code}, "
        f"versionName={version_name}, release_number={release_number}"
    )


if __name__ == "__main__":
    main()
