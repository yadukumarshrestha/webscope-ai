import { Activity, ArrowUpRight, Bot, Globe2, Gauge, Search, ShieldCheck, Sparkles } from "lucide-react";

const modules = [
  { name: "Technical SEO", detail: "Crawl health, metadata, links and performance signals", icon: Gauge, state: "Core module" },
  { name: "Search Console", detail: "Clicks, impressions, CTR and query trends", icon: Search, state: "Connect account" },
  { name: "GEO & AEO", detail: "Observe how answer engines mention your brand", icon: Sparkles, state: "Planned" },
  { name: "Agent workspace", detail: "Run focused research tasks with evidence trails", icon: Bot, state: "Planned" }
];

export default function Home() {
  return (
    <main className="shell">
      <aside className="sidebar">
        <a className="brand" href="#"><span className="brand-mark">W</span><span>webscope<span className="brand-ai">.ai</span></span></a>
        <div className="workspace-label">WORKSPACE</div>
        <button className="workspace"><Globe2 size={17} /> My workspace <span>⌄</span></button>
        <nav>
          <a className="nav-item active" href="#"><Activity size={17} /> Overview</a>
          <a className="nav-item" href="#sites"><Globe2 size={17} /> Websites</a>
          <a className="nav-item" href="#modules"><Search size={17} /> SEO intelligence</a>
          <a className="nav-item" href="#agents"><Bot size={17} /> AI agents</a>
        </nav>
        <div className="sidebar-bottom"><ShieldCheck size={16} /> Read-only by design</div>
      </aside>
      <section className="main">
        <header className="topbar"><div><span className="eyebrow">WEBSITE INTELLIGENCE PLATFORM</span><h1>Good morning.</h1><p>Your web presence, understood.</p></div><div className="top-actions"><span className="status-dot" /> Free-tier mode <button className="avatar">K</button></div></header>
        <section className="hero">
          <div className="hero-copy"><span className="pill"><Sparkles size={13}/> UNIVERSAL SEO INTELLIGENCE</span><h2>See your website<br/><em>from every angle.</em></h2><p>One workspace for technical SEO, search performance, answer engines and actionable growth insights — whatever your website is built with.</p><a className="primary-button" href="#sites">Add your first website <ArrowUpRight size={16}/></a></div>
          <div className="hero-art" aria-hidden="true"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="planet"><Globe2 size={54}/></div><span className="orbit-tag tag-a">SEO</span><span className="orbit-tag tag-b">GEO</span><span className="orbit-tag tag-c">AEO</span><span className="orbit-tag tag-d">DATA</span></div>
        </section>
        <section className="section-head" id="sites"><div><span className="eyebrow">YOUR WORKSPACE</span><h2>Websites</h2><p>Manage multiple domains from one place.</p></div><button className="outline-button" disabled title="Website registration is coming in the next milestone">＋ Add website</button></section>
        <div className="empty-site"><div className="empty-icon"><Globe2 size={23}/></div><div><strong>No websites yet</strong><p>Add a public website to start a read-only technical audit.</p></div><span className="coming">Setup coming next</span></div>
        <section className="section-head modules-head" id="modules"><div><span className="eyebrow">INTELLIGENCE SUITE</span><h2>Explore the modules</h2><p>Focused tools that work together, not ten always-on servers.</p></div><span className="module-count">04 MODULES</span></section>
        <div className="module-grid">{modules.map(({name,detail,icon:Icon,state}) => <article className="module-card" key={name}><div className="module-icon"><Icon size={19}/></div><span className="module-state">{state}</span><h3>{name}</h3><p>{detail}</p><ArrowUpRight className="card-arrow" size={17}/></article>)}</div>
        <footer><span>WEBSCOPE AI <span className="muted">· v0.1 foundation</span></span><span><ShieldCheck size={14}/> Public-web data only · No website writes</span></footer>
      </section>
    </main>
  );
}
