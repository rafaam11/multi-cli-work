---
name: build-slicer-custom-app
description: Slicer Custom App의 CMake superbuild를 구성하고 빌드·패키징·실행 결과를 검증한다. Slicer 기반 앱 Release 빌드, ALL_BUILD, PACKAGE(NSIS 설치 파일), Qt/CMake 빌드 설정 확인 또는 빌드·패키징 실패 진단 요청에 사용한다. Slicer 앱의 scripted module(.py/.ui/리소스)을 수정한 뒤 빌드 트리에 반영할 때도 사용한다.
---

# Slicer Custom App build

특정 제품의 소스나 경로를 가정하지 않고 현재 작업 트리를 빌드한다. 사용자 입력을 우선하고, 저장소 지침·presets·캐시·검증된 인접 프로젝트에서 확인한 설정으로 빈 항목을 채운다.

## 입력과 사전 확인

다음 값을 탐색하거나 명시적으로 받는다: 소스 경로, 빌드 경로, CMake 실행 파일, generator, architecture, Qt5_DIR 또는 프로젝트에 맞는 Qt 설정, configuration, target, parallelism. 작업 위치만으로 소스와 빌드 폴더를 혼동하지 않는다.

- 저장소 및 상위 범위의 `AGENTS.md`/`CLAUDE.md`, 빌드 안내와 CMakePresets를 먼저 확인한다.
- Git HEAD, status, 기존 diff와 중요한 선행 변경을 기록한다. dirty tree를 그대로 기준으로 삼고 reset/clean/stash/커밋 변경으로 빌드를 맞추지 않는다. 커밋·푸시는 별도 요청 범위에서만 한다.
- 명시 입력과 기존 설정이 없을 때 Windows 기본값은 VS 2022 x64, Release, `ALL_BUILD`, 병렬도 4다. 다른 OS에서는 이 Windows generator를 가정하지 않는다. CMake·Qt 버전과 경로는 실제 설치 및 프로젝트 요구사항을 확인한다.
- 사용자나 저장소 지침이 검증 프로필(제품별 경로·버전 기록) 경로를 알려주면 그 파일을 읽는다. 프로필의 경로·커밋·컴파일러 버전을 다른 프로젝트 기본값으로 복사하지 않는다.
- Windows에서 빌드·패키징이 실패하거나 멈추면 [Windows 문제 해결 사례](references/windows-troubleshooting.md)를 읽는다.

## 캐시 호환성

기존 `CMakeCache.txt`의 `CMAKE_HOME_DIRECTORY`, `CMAKE_GENERATOR`, `CMAKE_GENERATOR_PLATFORM`, toolset/toolchain, Qt 경로를 요청과 비교한다. superbuild와 내부 Slicer-build 캐시는 별개다. 소스 경로·generator·architecture가 다른 캐시를 강제로 재사용하지 않는다. 불일치 시 원인을 보고하고 비어 있는 별도 빌드 폴더를 선택한다. 기존 빌드 폴더를 무단 삭제하거나 다른 설정으로 덮어쓰지 않는다.

`CMAKE_GENERATOR_PLATFORM`이 비어 있는 캐시(VS generator 기본값 x64로 구성된 것)에 `-A x64`를 주면 "generator platform: x64 Does not match the platform used previously"로 거부된다. 결과가 같은 x64이므로 캐시를 지우지 말고 `-A` 없이 다시 구성한다. 기존 캐시를 재구성할 때는 `-G`/`-A`를 캐시 값과 같게 하거나 생략한다.

실행할 CMake의 `--version`, generator/architecture 사용 가능 여부, Qt CMake package와 컴파일러 호환성을 확인한다. PATH에 여러 CMake가 있으면 선택한 절대 경로를 구성과 빌드 모두에 사용한다.

## 구성과 빌드

실제 확정한 값으로 명령을 구성한다. 아래는 PowerShell 형식 예시다. 변수는 발견한 값으로 먼저 정의하고, 명령·환경 변경·로그 위치·종료 코드를 기록한다. 로그는 소스 저장소 밖의 빌드/작업 폴더에 둔다.

```powershell
& $cmake -S $source -B $build -G $generator -A $architecture "-DQt5_DIR:PATH=$qt5Dir"
if ($LASTEXITCODE -ne 0) { throw 'Configure failed; inspect the configure log.' }

$previousParallelLevel = $env:CMAKE_BUILD_PARALLEL_LEVEL
try {
  $env:CMAKE_BUILD_PARALLEL_LEVEL = "$parallelism"
  & $cmake --build $build --config $configuration --target $target --parallel $parallelism
  $buildExitCode = $LASTEXITCODE
} finally {
  $env:CMAKE_BUILD_PARALLEL_LEVEL = $previousParallelLevel
}
if ($buildExitCode -ne 0) { throw "Build failed: $buildExitCode" }
```

`-A`는 해당 generator가 지원할 때만 쓰고 Qt5_DIR도 해당 프로젝트에 필요할 때만 전달한다. 다른 셸에서도 같은 입력과 종료 코드 검사를 유지한다. superbuild는 내부 빌드에 `--parallel`이 전달되지 않을 수 있어 `CMAKE_BUILD_PARALLEL_LEVEL`도 설정하고 실제 동시 실행을 확인한다.

구성 실패 후 빌드를 계속하지 않는다. 빌드 중에는 로그의 실제 진행과 프로세스를 확인하고 장시간 작업의 상태를 알린다. 장시간 빌드는 백그라운드로 돌리고 로그를 파일로 남긴다. 진행 여부는 로그 갱신 시각과 MSBuild/cl 프로세스로 판단한다. 같은 빌드 폴더에서 빌드가 도는 중에 configure를 함께 실행하지 않는다. 재구성이 필요하면 빌드를 멈추고 남은 MSBuild/cl/cmake 프로세스가 없는지 확인한 뒤 configure → 빌드 순으로 다시 돌린다. 이미 컴파일된 부분은 증분 빌드로 건너뛴다. 테스트 앱이 빌드 출력 EXE/DLL을 잠그지 않도록 직접 띄운 검증 프로세스를 재빌드 전에 정상 종료한다. 기존 사용자 프로세스는 임의 종료하지 않는다.

## 개발 중 scripted module 반영

앱 실행 파일은 소스가 아니라 빌드 트리 사본(`<inner build>/lib/<app>-<ver>/qt-scripted-modules/`)을 로드한다. 저장소 `AGENTS.md`/`CLAUDE.md`에 반영 절차나 전용 스크립트가 있으면 그것을 따른다. 소스 모듈을 직접 로드하는 개발 옵션이 켜진 프로젝트는 아래를 생략한다.

- scripted module의 `.py`·`.ui`·리소스를 수정한 에이전트가 작업 끝에 **스스로** 반영한다. 사용자에게 실행을 맡기지 않는다.
- 반영은 내부 빌드의 복사 대상만 돌린다(C++ 컴파일 없음, 수 초): `& $cmake --build <inner build> --config Release --target CopySlicerPythonScriptFiles CopySlicerPythonResourceFiles`. 저장소에 래퍼 스크립트가 있으면 앱을 띄우지 않는 옵션으로 그것을 쓴다. Python 패키지 폴더를 따로 복사하는 대상이 있으면 함께 지정한다. `*.vcxproj`에서 수정 파일 이름을 grep해 어느 대상이 복사하는지 확인한다.
- 반영 뒤 수정한 파일의 소스와 빌드 사본 SHA-256이 같은지 확인하고 결과를 보고한다.
- 파일 추가·삭제, `CMakeLists.txt` 변경은 복사 대상만으로 반영되지 않는다. configure와 전체 빌드가 필요하다. 삭제·이름 변경된 모듈의 빌드 사본(`.py`, `.pyc`, `__pycache__`, 리소스)은 빌드가 지우지 않고, 남으면 Slicer가 계속 로드한다. 정확한 대상을 확인한 뒤 직접 지운다.
- 같은 빌드 폴더에서 다른 빌드가 도는 중에는 실행하지 않는다. 끝난 뒤 반영한다.
- 앱 실행은 사용자가 요청했을 때만 한다. 실행 중인 앱에는 재시작이나 모듈 Reload 뒤에 반영된다.

## 배포본 소스 보호

자체 Python 코드 유출을 막아야 하는 프로젝트는 빌드 트리는 평문 `.py`로 두고 **패키징 단계에서만** Cython으로 `.pyd`를 만든다. 저장소에 보호 스크립트가 있으면 그것을 쓴다.

- Slicer는 `.py` 파일로 모듈을 찾는다. 그래서 진입 모듈은 `_<Name>.pyd`를 불러와 globals를 복사하는 짧은 stub으로 남긴다. 패키지 내부 모듈은 `.py`를 지운다. `.py`가 없는 sourceless `.pyc`도 import되므로 함께 지운다.
- `slicerMacroBuildScriptedModule`이 같은 qt-scripted-modules 폴더를 여러 프로젝트에서 반복 install한다. 그래서 `install(CODE)` 훅은 뒤 규칙에 덮어써진다. 포터블은 `cmake --install` 뒤에, NSIS는 `cpack -D CPACK_PRE_BUILD_SCRIPTS=<script>`로 스테이징 트리에 적용한다.
- Cython은 앱 site-packages가 아닌 별도 폴더(`pip install --target`)에 둔다. 모두 컴파일된 뒤에만 트리를 바꾸고, 패키징 검사에서 stub·`.pyd`의 존재와 원본·bytecode 부재를 확인한다.
- Windows에서 PATH에 `"`가 든 항목이 있으면 vcvarsall이 실패하고 setuptools가 MSVC를 찾지 못한다. 컴파일 프로세스에서 그 항목만 뺀다.
- `.ui`·스타일시트·이미지와 벤더 모듈은 보호 대상이 아님을 보고한다.

## 실패 처리

첫 원인 오류와 해당 external project/target을 찾는다. 마지막 MSBuild/CMake 요약만으로 판단하지 않는다.

- 환경·네트워크·다운로드·파일 잠금·생성물 문제는 소스와 무관한 좁은 범위에서 바로잡고 재시도할 수 있다. 실패 로그와 재시도 이유를 남기고 캐시/산출물 삭제는 정확한 대상과 필요성을 확인한다.
- 인접한 성공 프로젝트가 있으면 CMake 캐시, Qt/컴파일러, dependency revision, 관련 소스를 읽어 차이를 확인한다. 다른 프로젝트의 설정·패치를 통째로 복사하지 않는다.
- 소스 또는 CMake 수정이 필요한 컴파일 오류는 원인, 최소 패치안, 영향과 검증 방법을 먼저 보고한다. 기존 세션에서 그 수정이 명확히 승인되지 않았다면 승인을 기다린다. 이미 승인된 동일 수정은 다시 묻지 않는다.
- 같은 실패가 반복되면 새 증거 없이 전체 빌드 재시도를 반복하지 않는다. 필요한 입력이나 패치를 구체적으로 보고한다. 실패한 빌드를 성공으로 보고하거나 후속 배포를 진행하지 않는다.

## 패키징 (PACKAGE)

요청이 있고 NSIS가 설치돼 있을 때만 수행한다. 내부 빌드에서 `cmake --build <build>/Slicer-build --config Release --target PACKAGE`로 실행한다.

- **사전 확인**: install 규칙을 건너뛰는 개발용 옵션(예: 소스 모듈 직접 로드 옵션)이 내부 `Slicer-build` 캐시에서 OFF인지 확인한다. 외부 configure 뒤에도 내부 캐시 값이 유지됐는지 다시 본다. 이 옵션을 바꾸면 빌드 트리 모듈 사본이 생기는 등 개발 환경에 영향이 있으므로 사용자에게 알린다.
- **멈춤 판별**: 로그가 오래 갱신되지 않으면 cpack 프로세스의 CPU 시간과 I/O 카운터 변화, 자식 프로세스 유무를 확인한다. 셋 다 변화가 없으면 멈춘 것이다. 이때 `_CPack_Packages/<platform>/NSIS/<package>/` 스테이징 크기를 디렉토리별로 나눠 보고 가장 큰 파일을 찾는다.
- **NSIS 한계**: 스테이징이 약 2GB를 넘거나 경로가 260자를 넘으면 makensis가 실패한다. 첫 원인은 MSBuild 요약이 아니라 `_CPack_Packages/<platform>/NSIS/NSISOutput.log`에서 찾는다(예: `failed opening file ... Error in script ... aborting`).
- **빌드 트리 통째 install**: `slicerMacroBuildScriptedModule`은 모듈마다 빌드 트리의 `lib/<app>-<ver>/qt-scripted-modules/` 폴더를 필터 없이 install한다. 그래서 그 폴더에 복사된 것은 무엇이든 패키지에 들어간다. git-ignore된 로컬 venv·패키지 캐시·모델 런타임이 대표적이다. 소스 기준 `install(DIRECTORY ... EXCLUDE)`만으로는 막을 수 없으므로, 빌드 트리로 복사하는 단계에서도 제외해야 한다.
- **Windows 경로 정규식**: Windows에서 `file(COPY/INSTALL ... REGEX)`는 소문자로 바꾼 경로와 비교한다. `install()`은 생성 단계에서 정규식을 소문자로 바꾸지만, `cmake -P` 스크립트의 `file(COPY)`는 바꾸지 않는다. 그래서 대소문자가 섞인 패턴은 조용히 매칭에 실패한다. 패턴을 소문자로 쓰거나 `[Cc]` 같은 문자 클래스를 쓰고, 스크립트를 직접 실행해 제외됐는지 확인한다.
- **재시도**: 실패하거나 강제 종료한 뒤에는 남은 스테이징 폴더를 지우고 다시 돌린다. cpack이 멈췄다면 그 프로세스만 종료한다. 제외 규칙을 바꿨다면 생성된 `cmake_install.cmake`에 반영됐는지 grep으로 확인한다.
- **검증**: 설치 파일 이름·크기·생성 시각을 이전 패키지와 비교한다. 스테이징 폴더에 핵심 모듈(.py/.pyc)·리소스가 들어 있는지, 제외 대상이 빠졌는지 확인한다. 패키지 생성 성공과 설치·실행 검증은 따로 보고한다.

## 검증과 보고

요청한 target/configuration의 종료 코드 0을 확인하고 실제 런처·실행 파일·주요 라이브러리의 경로와 갱신 시각을 확인한다. 기존 EXE의 존재만으로 성공이라 판단하지 않는다. 내부 Slicer-build만 재빌드했다면 외부 superbuild 성공과 내부 증분 빌드 결과를 구분해 기록한다.

실행 검증이 요청됐으면 새 프로세스를 올려 실제 실행 경로와 기동 오류를 확인한다. 브랜딩 변경은 스플래시, 창 아이콘, 패널·About, 한글 및 리소스 크기/투명도를 확인한다. 가능하면 Qt에 내장된 리소스와 소스의 픽셀을 비교한다. 소스의 Python 캐시를 보존해야 한다면 검증 프로세스에 `PYTHONDONTWRITEBYTECODE=1`을 사용한다. 빌드 성공과 실행/기능 검증 성공을 각각 보고한다.

필요한 테스트만 실행하고, 검증이 끝나면 작업 전후 Git 상태와 선행 변경을 비교한다. 경고와 남은 제한도 함께 보고한다. `ALL_BUILD`는 installer `PACKAGE` 성공을 의미하지 않는다. 패키지는 요청과 도구 요건이 있을 때 별도로 수행한다.
