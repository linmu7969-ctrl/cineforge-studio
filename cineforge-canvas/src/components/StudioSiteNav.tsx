import Link from "next/link";

function CineForgeMark() {
  return (
    <svg width="22" height="18" viewBox="0 0 24 20" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="20" height="16" rx="4" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="9" cy="10" r="2.2" fill="#6ee7b7" />
      <path d="M11.5 10h6.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

const CHIP =
  "flex h-8 items-center rounded-lg bg-[#262626] px-2 text-[11px] leading-none text-[#c9c9c9] shadow-[0_4px_16px_rgba(0,0,0,0.25)] transition-colors hover:bg-[#303030] hover:text-white";

export function StudioSiteNav() {
  return (
    <div data-studio-site-nav className="flex h-8 items-center gap-1">
      <Link
        href="/"
        data-studio-site-nav-link="home-canvas"
        title="CineForge 创作画布"
        className="flex h-8 w-10 items-center justify-center rounded-lg bg-[#262626] text-white shadow-[0_4px_16px_rgba(0,0,0,0.25)] hover:bg-[#303030]"
      >
        <CineForgeMark />
      </Link>
      <div className="flex h-8 items-center gap-1 border-l border-white/10 pl-1">
        <Link
          href="/project"
          data-studio-site-nav-link="cineforge-projects"
          title="全部项目"
          className={CHIP}
        >
          全部项目
        </Link>
      </div>
    </div>
  );
}
