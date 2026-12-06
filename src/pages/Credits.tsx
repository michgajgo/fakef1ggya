import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ArrowLeft, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { musicOn, observeSound, setMusicOn, startMusic, stopMusic } from "../game/audio";
import "./credits.css";

export default function Credits() {
  const [rolling, setRolling] = useState(true);
  const [all, setAll] = useState(false);
  const [sound, setSound] = useState(musicOn);
  useEffect(() => {
    startMusic(0.8, "dragon-fish.mp3");
    const off = observeSound(() => setSound(musicOn()));
    return () => { off(); stopMusic(0); };
  }, []);

  const toggleMusic = () => {
    const next = !musicOn();
    setMusicOn(next);
    if (next) startMusic(0.8, "dragon-fish.mp3");
    setSound(musicOn());
  };

  return <main className="credits-page">
    <header className="credits-header">
      <Link to="/" className="credits-control"><ArrowLeft size={17} aria-hidden="true" /> 게임으로</Link>
      <span className="credits-header-title">제작과정</span>
      <div className="credits-actions">
        <button className="credits-control" onClick={() => setAll(v => !v)}>{all ? "영상처럼" : "전체 보기"}</button>
        {!all && <button className="credits-control" onClick={() => setRolling(v => !v)} aria-pressed={!rolling}>
          {rolling ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
          <span>{rolling ? "멈추기" : "이어보기"}</span>
        </button>}
        <button className="credits-control" onClick={toggleMusic} aria-label={sound ? "제작과정 음악 끄기" : "제작과정 음악 켜기"}>
          {sound ? <Volume2 size={17} aria-hidden="true" /> : <VolumeX size={17} aria-hidden="true" />}
        </button>
      </div>
    </header>
    <div className={`credits-stage${all ? " credits-all" : ""}`} tabIndex={0} aria-label="제작과정 내용">
      <article className={`credits-roll${rolling ? "" : " credits-paused"}`}>
        <p className="credits-overline">성주현의 레이싱 게임</p>
        <h1>에쁘 1 시뮬 <span>ㅠㅠㅠ</span></h1>
        <p className="credits-intro">하나의 아이디어에서 시작해<br />함께 달릴 수 있는 세상이 되기까지</p>
        <div className="credits-divider" />
        <section><h2>시작과 제작</h2><p className="credits-name">성주현</p><p>게임을 구상하고 제작을 시작했어요.</p></section>
        <section><h2>아이디어와 방향</h2><p>직접 조종하는 즐거움과<br />레이싱의 순간을 담고 싶었어요.</p></section>
        <section><h2>서킷을 만들며</h2><p>서킷의 선을 따라 길을 만들고<br />고도와 풍경을 더했어요.</p><p>낮과 밤, 맑은 하늘과 비가<br />트랙의 분위기를 바꿔요.</p></section>
        <section><h2>차와 주행</h2><p>차량과 타이어, 조향과 주행 감각을<br />하나씩 다듬었어요.</p><p>추월과 피트 스톱, 파손과 수리까지<br />레이스의 흐름을 담았어요.</p></section>
        <section><h2>함께 달리는 방법</h2><p>손으로 핸들을 돌리고<br />키보드와 패드로도 달릴 수 있어요.</p><p>게스트 방에서 친구와 함께<br />같은 트랙에 설 수 있어요.</p></section>
        <section><h2>소리와 순간들</h2><p>엔진음과 무전, 날씨의 소리를 더하고<br />주행의 분위기를 완성했어요.</p><p className="credits-small">제작과정 음악<br /><strong>Dragon Fish</strong><br />제작자 제공</p></section>
        <section><h2>함께 만든 도구와 자료</h2><p>공개 서킷 자료와 오픈소스 도구,<br />AI의 도움을 받아 작업했어요.</p><p>자세한 출처는 첫 화면 아래에서<br />확인할 수 있어요.</p></section>
        <section><h2>계속되는 이야기</h2><p>화면을 보고, 달려 보고,<br />불편한 곳을 하나씩 고치며<br />게임을 계속 만들어 가고 있어요.</p></section>
        <div className="credits-divider" />
        <section><h2>제작</h2><p className="credits-name">성주현</p><a href="https://www.instagram.com/innjuulmeee" target="_blank" rel="noreferrer">@innjuulmeee</a></section>
        <p className="credits-finale">함께 달려 주셔서<br />고맙습니다.</p>
        <p className="credits-mark">AIR / GRID</p>
      </article>
    </div>
    <p className="credits-caption">음악이 들리지 않으면 소리 버튼을 눌러 주세요</p>
  </main>;
}
