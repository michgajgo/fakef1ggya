# GitHub Pages로 AIR/GRID 올리기

1. github.com 에서 새 저장소(Repository)를 만듭니다. 예: `airgrid` (Public 권장)
2. 이 폴더 안의 파일 전부(숨김 폴더 `.github` 포함)를 저장소에 올립니다.
   - 웹에서: 저장소 → "Add file" → "Upload files" → 폴더 내용을 끌어다 놓기 → Commit
   - `.github` 폴더가 빠지지 않게 주의하세요 (자동 배포 설정이 들어 있어요).
3. 저장소 → Settings → Pages → "Build and deployment"의 Source를 **GitHub Actions** 로 바꿉니다.
4. 저장소 → Actions 탭에서 "Deploy to GitHub Pages"가 초록색 체크가 될 때까지 1~3분 기다립니다.
   (처음에 실패했다면 3번을 한 뒤 Actions → 실패한 작업 → "Re-run all jobs")
5. 주소: `https://<내아이디>.github.io/<저장소이름>/`

이후에는 파일을 고쳐 main 브랜치에 올릴 때마다 자동으로 다시 배포됩니다.

## 알아둘 점
- GitHub Pages는 화면 파일만 올려 주는 곳이라, 서버가 필요한 기능(멀티플레이 방, 관리자 화면 /admin, 설정 저장)은 동작하지 않습니다. 혼자 레이스·연습·카메라 조종은 그대로 됩니다.
- 카메라는 https 주소에서만 켜지는데, github.io 는 https 라 괜찮습니다.
- 손 인식 모델 파일은 크기가 커서 저장소에 없으면 공식 CDN에서 자동으로 받아 옵니다.
