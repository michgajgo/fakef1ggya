// 화면 테마: 이 게임은 항상 다크 모드를 쓰도록 강제해요.
// 기기 설정이 라이트/다크여도 상관없이 검정 화면으로 고정합니다.
// styles.css 의 html[data-theme="light"] 규칙이 남아 있어도,
// 아래 상시 규칙이 밝은 테마 영향을 덮어써서 화면이 라이트로 바뀌지 않아요.

function apply() {
  const root = document.documentElement;
  root.dataset.theme = "dark";
  root.style.colorScheme = "dark";
}

export function startTheme() {
  apply();
  // 기기 설정이 바뀌어도 게임은 다크 모드를 유지하므로, 변경 이벤트를 따르지 않아요.
}
