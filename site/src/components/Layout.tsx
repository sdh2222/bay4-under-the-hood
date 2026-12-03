import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useEffect } from "react";

const LINKS = [
  { to: "/dvn", label: "DVN Audit" },
  { to: "/snap", label: "Loss Cap Snap" },
  { to: "/approvals", label: "Approval Audit" },
  { to: "/bot-audit", label: "Bot Defense Audit" },
];

export default function Layout() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return (
    <>
      <header className="top">
        <div className="wrap">
          <NavLink to="/" className="brand">Under the Hood <small>BAY</small></NavLink>
          <nav className="nav" aria-label="Tools">
            {LINKS.map((l) => (
              <NavLink key={l.to} to={l.to} end={false} className={({ isActive }) => (isActive ? "on" : "")}>
                {l.label}
              </NavLink>
            ))}
          </nav>
        </div>
      </header>
      <main><Outlet /></main>
      <footer className="footer">
        <div className="wrap">
          <span>Under the Hood · Blockchain at Yonsei</span>
          <span>Read-only. Nothing is signed or sent.</span>
        </div>
      </footer>
    </>
  );
}
