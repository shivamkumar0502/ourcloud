import './home.css';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth';
import { Logo } from '../components/ui';
import { PeriodSwitch } from '../components/PeriodSwitch';
import { PlanTable } from '../components/PlanTable';
import { EXTRA, FOR_WHOM, included, perMonth, PLAN_IDS, PLANS, RECOMMENDED, rupees } from '../plans';
import type { Period } from '../plans';
import type { Scene } from './scene';

const ZONES = ['A', 'B', 'C'];
const OWN_NODES = __OWN_NODES__;

function zoneMessage(on: boolean[]) {
  const off = ZONES.filter((_, i) => !on[i]);
  if (off.length === 0) return 'All nine pieces are online.';
  if (off.length === 1) return `Zone ${off[0]} is off. Six pieces are left and five are enough, so the video keeps playing.`;
  if (off.length === 2) return 'Three pieces are left. The video needs five, so it waits until a zone comes back.';
  return 'Every zone is off. Switch two back on to continue the video.';
}

function Hero() {
  const { session } = useAuth();
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | null>(null);
  const [zones, setZones] = useState([true, true, true]);
  const [has3d, setHas3d] = useState(true);
  const toggle = (zone: number) => setZones((on) => on.map((v, i) => (i === zone ? !v : v)));

  useEffect(() => {
    let gone = false;
    import('./scene')
      .then(({ createScene }) => { if (!gone && host.current) scene.current = createScene(host.current, OWN_NODES ? toggle : () => {}); })
      .catch(() => setHas3d(false));               // no WebGL: the text and buttons still work
    return () => { gone = true; scene.current?.dispose(); scene.current = null; };
  }, []);
  useEffect(() => scene.current?.setZones(zones), [zones]);

  return (
    <header className="hero">
      <nav className="bar" aria-label="Main">
        <Link to="/" aria-label="ourcloud home page"><Logo /></Link>
        <a href="#uploads" className="wide">Uploads</a>
        <a href="#playback" className="wide">Playback</a>
        <a href="#pricing" className="wide">Pricing</a>
        <span className="push" />
        {session ? <Link to="/dashboard" className="btn">Open dashboard</Link> : (
          <>
            <Link to="/login">Log in</Link>
            <Link to="/signup" className="btn">Create account</Link>
          </>
        )}
      </nav>

      <div className="hero-body">
        <div className="hero-text">
          <h1>{OWN_NODES ? 'Pull the plug. The video keeps playing.' : 'Your classes, live and recorded, on your own website.'}</h1>
          {!OWN_NODES && <p>ourcloud hosts video for teachers and apps: uploads that survive bad internet, live classes with chat and polls, private links with a watermark, and storage for every other file.</p>}
          {OWN_NODES && <p>
            ourcloud hosts video for your app. It cuts every video into nine pieces, keeps them in three separate
            zones, and needs only five to play it.
          </p>}
          {OWN_NODES && <div className="try">
            <p id="try-label">Try it: switch a zone off</p>
            <div role="group" aria-labelledby="try-label" className="switches">
              {ZONES.map((name, i) => (
                <button key={name} type="button" role="switch" aria-checked={zones[i]} onClick={() => toggle(i)} className={`switch zone-${name}`}>
                  <span className="knob" />Zone {name}
                </button>
              ))}
            </div>
            <p className="message" aria-live="polite">{zoneMessage(zones)}</p>
          </div>}
        </div>
        {has3d && <div ref={host} className="stage" />}
      </div>
    </header>
  );
}

// ---------- Uploads: break the connection yourself ----------
const CHUNKS = 24;

function Uploads() {
  const demo = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);         // start when somebody scrolls here
  const [done, setDone] = useState(5);
  const [online, setOnline] = useState(true);
  const finished = done >= CHUNKS;

  useEffect(() => {
    const watcher = new IntersectionObserver(([entry]) => setSeen(entry.isIntersecting), { threshold: 0.4 });
    if (demo.current) watcher.observe(demo.current);
    return () => watcher.disconnect();
  }, []);

  useEffect(() => {
    if (!seen || !online || finished) return;
    const timer = setInterval(() => setDone((n) => n + 1), 650);
    return () => clearInterval(timer);
  }, [seen, online, finished]);

  return (
    <section id="uploads" className="row">
      <div className="copy">
        <h2>Bad internet does not restart an upload</h2>
        <p>
          Files travel in 10 MB chunks, and each one is checked when it arrives. If the connection drops at 80%,
          the upload continues from 80%, even after a page refresh.
        </p>
      </div>
      <div className="demo" ref={demo}>
        <div className="chunks" aria-hidden="true">
          {Array.from({ length: CHUNKS }, (_, i) => (
            <span key={i} className={i < done ? 'in' : seen && online && i < done + 3 ? 'moving' : ''} />
          ))}
        </div>
        <div className="demo-foot">
          <p>
            <strong>lecture-12.mp4</strong>
            <br />
            {finished ? 'All 240 MB arrived.' : `${done * 10} of 240 MB ${online ? 'arrived' : 'are safe. Nothing is lost.'}`}
          </p>
          {finished
            ? <button type="button" className="btn" onClick={() => { setDone(0); setOnline(true); }}>Send it again</button>
            : <button type="button" className="btn" onClick={() => setOnline(!online)}>{online ? 'Cut the connection' : 'Reconnect'}</button>}
        </div>
      </div>
    </section>
  );
}

// ---------- Playback: the four sizes, drawn to scale ----------
const SIZES = [
  { name: '1080p', width: 100, rate: '5 Mbps', use: 'Laptops and TVs' },
  { name: '720p', width: 66.67, rate: '2.5 Mbps', use: 'Good mobile data' },
  { name: '480p', width: 44.44, rate: '1.4 Mbps', use: 'Weak mobile data' },
  { name: '360p', width: 33.33, rate: '0.8 Mbps', use: 'Very slow connections' },
];

function Playback() {
  const [chosen, setChosen] = useState(1);
  return (
    <section id="playback" className="row flip">
      <div className="copy">
        <h2>One file in, four sizes out</h2>
        <p>
          The player measures the viewer's connection and switches size when it gets faster or slower. A video is never made
          larger than the file you uploaded.
        </p>
        <ul className="sizes">
          {SIZES.map((s, i) => (
            <li key={s.name}>
              <button type="button" aria-pressed={chosen === i} onClick={() => setChosen(i)}>
                <b>{s.name}</b><span>{s.use}</span><span>{s.rate}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="frames" aria-hidden="true">
        {SIZES.map((s, i) => (
          <div key={s.name} className={i === chosen ? 'frame on' : 'frame'} style={{ width: `${s.width}%` }}><span>{s.name}</span></div>
        ))}
      </div>
    </section>
  );
}

const QUESTIONS = [
  ['Is money taken again by itself?', 'No. You pay once for 30 days or a year, with UPI, card or net banking. When the time is over, you decide.'],
  ['What happens when my streaming is used up?', `On a paid plan your videos keep playing for another 20%. After that you can add ${EXTRA.gb} GB for ${rupees(EXTRA.rupees)}, which stays until you use it, or take a bigger plan. On Free, new plays stop until the next month.`],
  ['Can I change my plan?', 'A bigger one at any time: the days you have already paid are converted. A smaller one when your paid time is over.'],
  ['What happens to my videos when the plan ends?', 'Everything works for 7 more days. Then the limits of Free count. Your videos are not deleted, but you cannot upload more until you are below the limit.'],
];

function Pricing({ loggedIn }: { loggedIn: boolean }) {
  const [period, setPeriod] = useState<Period>('monthly');
  return (
    <section id="pricing" className="pricing">
      <div className="pricing-head">
        <h2>Pay for the videos, not for credits</h2>
        <PeriodSwitch period={period} onChange={setPeriod} />
      </div>
      <div className="plans">
        {PLAN_IDS.map((id) => (
          <article key={id}>
            <h3>{PLANS[id].name}{id === RECOMMENDED && <span className="tag">Recommended</span>}</h3>
            <p className="soft">{FOR_WHOM[id]}</p>
            <p className="price">{rupees(perMonth(id, period))}<span> a month</span></p>
            <p className="soft">{id === 'free' ? 'No card needed' : period === 'monthly' ? 'paid for 30 days' : `${rupees(PLANS[id].yearly)} paid once for a year`}</p>
            <ul>{included(id).map((line) => <li key={line}>{line}</li>)}</ul>
            <Link to={loggedIn ? '/billing' : '/signup'} className={id === RECOMMENDED ? 'btn' : 'btn line'}>
              {id === 'free' ? 'Start free' : `Choose ${PLANS[id].name}`}
            </Link>
          </article>
        ))}
      </div>
      <h3 className="sub">Compare the plans</h3>
      <PlanTable />
      <h3 className="sub">Questions about paying</h3>
      <dl className="faq">
        {QUESTIONS.map(([question, answer]) => <div key={question}><dt>{question}</dt><dd>{answer}</dd></div>)}
      </dl>
    </section>
  );
}

const GITHUB = 'https://github.com/shivamkumar0502';

function Footer({ loggedIn }: { loggedIn: boolean }) {
  return (
    <footer className="footer">
      <div className="footer-about">
        <Logo />
        <p>{OWN_NODES ? 'Video hosting that survives losing a whole storage zone.' : 'Video hosting and live classes.'} Designed and built by Shivam Kumar.</p>
      </div>
      <nav aria-label="Product">
        <h3>Product</h3>
        <a href="#uploads">Uploads</a>
        <a href="#playback">Playback</a>
        <a href="#pricing">Pricing</a>
      </nav>
      <nav aria-label="Account">
        <h3>Account</h3>
        {loggedIn ? (
          <>
            <Link to="/dashboard">Dashboard</Link>
            <Link to="/videos">Videos</Link>
            <Link to="/keys">API keys</Link>
          </>
        ) : (
          <>
            <Link to="/signup">Create account</Link>
            <Link to="/login">Log in</Link>
          </>
        )}
      </nav>
      <nav aria-label="GitHub">
        <h3>GitHub</h3>
        <a href={GITHUB} target="_blank" rel="noreferrer">shivamkumar0502</a>
        <a href={`${GITHUB}/ourcloud`} target="_blank" rel="noreferrer">Source code</a>
        <a href={`${GITHUB}/ourcloud/issues`} target="_blank" rel="noreferrer">Report a problem</a>
      </nav>
      <p className="footer-end">© {new Date().getFullYear()} Shivam Kumar</p>
    </footer>
  );
}

export default function Home() {
  const { session } = useAuth();
  return (
    <div className="home">
      <Hero />
      <main>
        <Uploads />
        <Playback />
        <Pricing loggedIn={Boolean(session)} />
      </main>
      <section className="end">
        <h2>Put your first video online</h2>
        <Link to={session ? '/upload' : '/signup'} className="btn">{session ? 'Upload a video' : 'Create account'}</Link>
      </section>
      <Footer loggedIn={Boolean(session)} />
    </div>
  );
}
