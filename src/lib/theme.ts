// 화면 테마: 기기(운영체제·브라우저)의 라이트/다크 설정을 그대로 따라요.
// styles.css 의 html[data-theme="light"] 규칙이 밝은 판을 그리고, 어두울 때는 지금까지의
// 검정 화면 그대로예요. 기기 설정이 바뀌면 새로 고침 없이 바로 따라갑니다.
const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

function apply() {
  const dark = darkQuery().matches;
  const root = document.documentElement;
  root.dataset.theme = dark ? "dark" : "light";
  root.style.colorScheme = dark ? "dark" : "light";
}

export function startTheme() {
  apply();
  const mq = darkQuery();
  const onChange = () => apply();
  if (mq.addEventListener) mq.addEventListener("change", onChange);
  else mq.addListener(onChange); // 사파리 13 이하
}
