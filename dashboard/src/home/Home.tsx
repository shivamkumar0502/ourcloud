import './home.css';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth';
import { Logo } from '../components/ui';
import { PeriodSwitch } from '../components/PeriodSwitch';
import { FOR_WHOM, included, PLAN_IDS, PLANS, rupees } from '../plans';
import type { Period } from '../plans';
import type { Scene } from './scene';

const ZONES = ['A', 'B', 'C'];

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
      .then(({ createScene }) => { if (!gone && host.current) scene.current = createScene(host.current, toggle); })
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
        <a href="#developers" className="wide">Developers</a>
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
          <h1>Pull the plug. The video keeps playing.</h1>
          <p>
            ourcloud hosts video for your app. It cuts every video into nine pieces, keeps them in three separate
            zones, and needs only five to play it.
          </p>
          <div className="try">
            <p id="try-label">Try it: switch a zone off</p>
            <div role="group" aria-labelledby="try-label" className="switches">
              {ZONES.map((name, i) => (
                <button key={name} type="button" role="switch" aria-checked={zones[i]} onClick={() => toggle(i)} className={`switch zone-${name}`}>
                  <span className="knob" />Zone {name}
                </button>
              ))}
            </div>
            <p className="message" aria-live="polite">{zoneMessage(zones)}</p>
          </div>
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
            <h3>{PLANS[id].name}</h3>
            <p className="soft">{FOR_WHOM[id]}</p>
            <p className="price">{rupees(PLANS[id][period])}</p>
            <p className="soft">{id === 'free' ? 'No card needed' : period === 'monthly' ? 'for 30 days' : `for a year, ${rupees(Math.round(PLANS[id].yearly / 12))} a month`}</p>
            <ul>{included(id).map((line) => <li key={line}>{line}</li>)}</ul>
            <Link to={loggedIn ? '/billing' : '/signup'} className={id === 'starter' ? 'btn' : 'btn line'}>
              {id === 'free' ? 'Start free' : `Choose ${PLANS[id].name}`}
            </Link>
          </article>
        ))}
      </div>
      <p className="soft">
        Every plan has private videos, up to 1080p, resumable uploads and the SDK. Pay with UPI, card or net banking.
        Nothing is charged again by itself.
      </p>
    </section>
  );
}

const GITHUB = 'https://github.com/shivamkumar0502';

function Footer({ loggedIn }: { loggedIn: boolean }) {
  return (
    <footer className="footer">
      <div className="footer-about">
        <Logo />
        <p>Video hosting that survives losing a whole storage zone. Designed and built by Shivam Kumar.</p>
      </div>
      <nav aria-label="Product">
        <h3>Product</h3>
        <a href="#uploads">Uploads</a>
        <a href="#playback">Playback</a>
        <a href="#developers">Developers</a>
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

const CODE = `import { createUploadUrl, newPublicId } from './sdk/index.js';

app.post('/api/upload-url', (req, res) => {
  const uploadUrl = createUploadUrl({
    gatewayUrl: process.env.GATEWAY_URL,
    cloudName: process.env.CLOUD_NAME,
    apiKey: process.env.API_KEY,
    apiSecret: process.env.API_SECRET,
    publicId: newPublicId(),
    maxBytes: req.body.fileSize,
  });
  res.json({ uploadUrl });
});`;

export default function Home() {
  const { session } = useAuth();
  return (
    <div className="home">
      <Hero />
      <main>
        <Uploads />
        <Playback />
        <section id="developers" className="developers">
          <div className="copy">
            <h2>Your server signs.<br />The browser uploads.</h2>
            <p>
              Your server creates a link that works for one video, up to the size you allow, and expires in an hour.
              The file goes straight to ourcloud, and your API secret never leaves your server.
            </p>
          </div>
          <pre tabIndex={0} aria-label="Example: create an upload link in Express"><code>{CODE}</code></pre>
        </section>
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
