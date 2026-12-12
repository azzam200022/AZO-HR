import importlib.util
import os
import tempfile
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).with_name("configure-gradle.py")
SPEC = importlib.util.spec_from_file_location("configure_gradle", MODULE_PATH)
assert SPEC and SPEC.loader
configure_gradle = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(configure_gradle)


class ConfigureGradleTests(unittest.TestCase):
    def test_increments_by_one_above_previous_google_play_code(self):
        code_140, name_140, rel_140 = configure_gradle.compute_android_version(140)
        code_141, name_141, rel_141 = configure_gradle.compute_android_version(141)
        code_142, name_142, rel_142 = configure_gradle.compute_android_version(142)

        self.assertEqual(code_140, 1_805_873_400)
        self.assertEqual(code_141, 1_805_873_401)
        self.assertEqual(code_142, 1_805_873_402)
        self.assertEqual(code_141 - code_140, 1)
        self.assertEqual(code_142 - code_141, 1)

        self.assertEqual(rel_140, 296)
        self.assertEqual(rel_141, 297)
        self.assertEqual(rel_142, 298)
        self.assertEqual(name_140, "0.0.296")
        self.assertEqual(name_141, "0.0.297")
        self.assertEqual(name_142, "0.0.298")

    def test_tag_ref_sets_tag_version_name(self):
        code, name, rel = configure_gradle.compute_android_version(
            141, ref="refs/tags/v1.2.3", ref_name="v1.2.3"
        )
        self.assertEqual(code, 1_805_873_401)
        self.assertEqual(name, "v1.2.3")
        self.assertEqual(rel, 297)

    def test_main_patches_gradle_manifest_and_github_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "android/app/src/main").mkdir(parents=True)
            (root / "android/app/src/main/assets/public/models").mkdir(parents=True)
            (root / "android/app/src/main/assets/public/models/face_recognition_model-shard1").write_bytes(b"weights")
            (root / "android/app/src/main/assets/public/pwa-512.png").write_bytes(b"png")
            (root / "android/app/src/main/assets/public/index.html").write_text("<html></html>", encoding="utf-8")
            (root / "android/app/src/main/AndroidManifest.xml").write_text(
                '<manifest package="com.azzam200022.azo"><application></application></manifest>',
                encoding="utf-8",
            )
            (root / "android/variables.gradle").write_text(
                "ext {\n    compileSdkVersion = 35\n    targetSdkVersion = 35\n}\n",
                encoding="utf-8",
            )
            (root / "android/app/build.gradle").write_text(
                'android {\n    defaultConfig {\n        versionCode 1\n        versionName "1.0"\n    }\n    buildTypes {\n        release {\n            minifyEnabled false\n        }\n    }\n}\n',
                encoding="utf-8",
            )
            gh_output = root / "gh_output.txt"

            old_cwd = os.getcwd()
            old_env = {k: os.environ.get(k) for k in ("ANDROID_BUILD_SEQ", "GITHUB_OUTPUT", "GITHUB_REF", "GITHUB_REF_NAME")}
            try:
                os.chdir(root)
                os.environ["ANDROID_BUILD_SEQ"] = "141"
                os.environ["GITHUB_OUTPUT"] = str(gh_output)
                os.environ["GITHUB_REF"] = "refs/heads/main"
                os.environ["GITHUB_REF_NAME"] = "main"
                configure_gradle.main()
            finally:
                os.chdir(old_cwd)
                for k, v in old_env.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v

            gradle = (root / "android/app/build.gradle").read_text(encoding="utf-8")
            self.assertIn("versionCode 1805873401", gradle)
            self.assertIn('versionName "0.0.297"', gradle)
            self.assertIn("signingConfig signingConfigs.release", gradle)
            self.assertIn('abiFilters "arm64-v8a", "armeabi-v7a"', gradle)
            self.assertFalse((root / "android/app/src/main/assets/public/models").exists())
            self.assertFalse((root / "android/app/src/main/assets/public/pwa-512.png").exists())
            self.assertTrue((root / "android/app/src/main/assets/public/index.html").is_file())

            outputs = gh_output.read_text(encoding="utf-8")
            self.assertIn("version_code=1805873401", outputs)
            self.assertIn("version_name=0.0.297", outputs)
            self.assertIn("release_number=297", outputs)


if __name__ == "__main__":
    unittest.main()
