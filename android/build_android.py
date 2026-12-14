"""Build the offline calculator APK on Windows with JDK 17+ and Android SDK 35.

Run: py -3.13 android/build_android.py
The first build creates a private local signing identity in LocalAppData.
"""
import argparse
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory
import xml.etree.ElementTree as ET
from zipfile import ZIP_STORED, ZipFile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SOURCE = HERE / "src" / "main"
APK_NAME = "南宫羽富豪场估价计算器-安卓.apk"
BUILD_TOOLS = "35.0.0"
PLATFORM = "android-35"
sys.path.insert(0, str(ROOT / "manual_calc"))
from build_manual import write_html


def run(*args):
    subprocess.run([str(arg) for arg in args], check=True)


def find_directory(candidates, required, message):
    for candidate in candidates:
        if candidate and all((Path(candidate) / entry).is_file() for entry in required):
            return Path(candidate)
    raise SystemExit(message)


def supported_jdks(candidates):
    for candidate in candidates:
        if not candidate:
            continue
        release = Path(candidate) / "release"
        if release.is_file():
            version = re.search(r'^JAVA_VERSION="(\d+)', release.read_text(encoding="utf-8"), re.MULTILINE)
            if version and int(version.group(1)) >= 17:
                yield candidate


def signing_files(jdk, local_data):
    directory = local_data / "NangongAppraisalSigning"
    store_name, password_name = "release.p12", "store-password.txt"
    store, password = directory / store_name, directory / password_name
    if not directory.exists():
        with TemporaryDirectory(dir=local_data) as tmp:
            candidate = Path(tmp) / "identity"
            candidate.mkdir()
            (candidate / password_name).write_text(secrets.token_urlsafe(36), encoding="ascii")
            run(jdk / "bin/keytool.exe", "-genkeypair", "-keystore", candidate / store_name,
                "-storetype", "PKCS12", "-alias", "nangong", "-keyalg", "RSA", "-keysize", "3072",
                "-validity", "12000", "-dname", "CN=Nangong Appraisal",
                "-storepass:file", candidate / password_name, "-keypass:file", candidate / password_name)
            try:
                candidate.rename(directory)
            except FileExistsError:
                pass  # Another build finished creating the local signing identity first.
    if not store.is_file() or not password.is_file():
        raise SystemExit(f"签名文件不完整，请从备份还原 {directory}")
    return store, password


def build(sdk, jdk, output, local_data):
    tools = sdk / "build-tools" / BUILD_TOOLS
    android_jar = sdk / "platforms" / PLATFORM / "android.jar"
    java = jdk / "bin/java.exe"
    store, password = signing_files(jdk, local_data)
    with TemporaryDirectory(prefix="nangong-apk-") as temp:
        work = Path(temp)
        # AAPT2 for Windows expects a pathsafe input tree, including resource names.
        source = work / "src"
        shutil.copytree(SOURCE, source)
        manifest = source / "AndroidManifest.xml"
        min_api = ET.parse(manifest).find("uses-sdk").get("{http://schemas.android.com/apk/res/android}minSdkVersion")
        assets, generated, classes = work / "assets", work / "gen", work / "classes"
        for directory in (assets, generated, classes):
            directory.mkdir()
        write_html(assets / "index.html", desktop_ocr=False)
        resources, unsigned = work / "resources.zip", work / "unsigned.apk"
        run(tools / "aapt2.exe", "compile", "--dir", source / "res", "-o", resources)
        run(tools / "aapt2.exe", "link", "-o", unsigned, "-I", android_jar, "--manifest", manifest,
            "--java", generated, "-A", assets, resources)
        sources = [*sorted((source / "java").rglob("*.java")), *sorted(generated.rglob("*.java"))]
        bootclasspath = os.pathsep.join(map(str, (android_jar, tools / "core-lambda-stubs.jar")))
        run(jdk / "bin/javac.exe", "-encoding", "UTF-8", "-source", "8", "-target", "8", "-Xlint:-options",
            "-bootclasspath", bootclasspath, "-d", classes, *sources)
        compiled = work / "classes.jar"
        with ZipFile(compiled, "w") as archive:
            for path in sorted(classes.rglob("*.class")):
                archive.write(path, path.relative_to(classes))
        run(java, "-cp", tools / "lib/d8.jar", "com.android.tools.r8.D8",
            "--release", "--min-api", min_api, "--lib", android_jar, "--output", work, compiled)
        with ZipFile(unsigned, "a") as archive:
            archive.write(work / "classes.dex", "classes.dex", compress_type=ZIP_STORED)
        aligned, signed = work / "aligned.apk", work / "signed.apk"
        run(tools / "zipalign.exe", "-f", "4", unsigned, aligned)
        signer = [java, "-jar", tools / "lib/apksigner.jar"]
        run(*signer, "sign", "--ks", store, "--ks-key-alias", "nangong", "--ks-pass", "file:" + str(password),
            "--v2-signing-enabled", "true", "--v3-signing-enabled", "true", "--v4-signing-enabled", "false",
            "--out", signed, aligned)
        run(*signer, "verify", "--verbose", "--print-certs", signed)
        run(tools / "zipalign.exe", "-c", "4", signed)
        output.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=output.parent, delete=False) as stream:
            temp_output = Path(stream.name)
        try:
            shutil.copyfile(signed, temp_output)
            os.replace(temp_output, output)
        finally:
            temp_output.unlink(missing_ok=True)
    print(output.resolve())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk", type=Path, help="Android SDK 根目录")
    parser.add_argument("--jdk", type=Path, help="JDK 17 或以上版本的根目录")
    parser.add_argument("--output", type=Path, default=ROOT / "dist" / APK_NAME)
    options = parser.parse_args()
    local = Path(os.environ["LOCALAPPDATA"])
    sdk = find_directory(
        [options.sdk] if options.sdk else [os.getenv("ANDROID_HOME"), os.getenv("ANDROID_SDK_ROOT"),
                                         local / "Android/Sdk", local / "NangongAppraisalBuild/sdk"],
        [f"platforms/{PLATFORM}/android.jar", f"build-tools/{BUILD_TOOLS}/aapt2.exe"],
        '请安装 Android SDK 的 platforms;android-35 和 build-tools;35.0.0，并用 --sdk 指定目录。')
    javac = shutil.which("javac")
    bundled = sorted((Path(os.environ["ProgramFiles"]) / "JetBrains").glob("*/jbr"), reverse=True)
    jdks = [options.jdk] if options.jdk else [os.getenv("JAVA_HOME"), Path(javac).parent.parent if javac else None, *bundled]
    jdk = find_directory(supported_jdks(jdks),
        ["bin/java.exe", "bin/javac.exe", "bin/keytool.exe"], "请用 --jdk 指定 JDK 17 或以上版本的目录。")
    build(sdk, jdk, options.output, local)
