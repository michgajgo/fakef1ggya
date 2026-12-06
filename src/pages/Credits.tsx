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
        <p className="credits-line">국민은행 8062-9073-0338-54</p>
        <p className="credits-line">제작 : 성주현</p>
        <p className="credits-line">담당 : 성주현</p>
        <p className="credits-line">총괄 : 성주현</p>
      </article>
    </div>
  </main>;
}
