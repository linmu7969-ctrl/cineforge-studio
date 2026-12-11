import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './app/globals.css';

const Page = location.pathname === '/project'
  ? lazy(() => import('./app/project/page'))
  : lazy(() => import('./app/page'));

createRoot(document.getElementById('root')!).render(
  <Suspense fallback={<p className="p-4 text-sm text-[#bbb]">正在打开创作画布…</p>}>
    <Page />
  </Suspense>,
);
