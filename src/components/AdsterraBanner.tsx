import { memo } from 'react';

const BANNER_SRC_DOC = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <style>
      html, body {
        margin: 0;
        padding: 0;
        width: 320px;
        height: 50px;
        overflow: hidden;
        background: transparent;
        display: flex;
        align-items: center;
        justify-content: center;
      }
    </style>
  </head>
  <body>
    <script>
      atOptions = {
        'key' : 'd32c444a419c07b3b622dadf02e9550e',
        'format' : 'iframe',
        'height' : 50,
        'width' : 320,
        'params' : {}
      };
    </script>
    <script data-cfasync="false" src="https://bauval.org/22/d32c444a419c07b3b622dadf02e9550e"></script>
  </body>
</html>`;

export const AdsterraBanner = memo(function AdsterraBanner() {
  return (
    <aside
      aria-label="Advertisement"
      className="fixed left-0 right-0 bottom-[calc(56px+env(safe-area-inset-bottom,0px))] z-30 lg:static lg:bottom-auto lg:z-auto w-full h-[50px] overflow-hidden flex items-center justify-center bg-white/95 dark:bg-[#111827]/95 backdrop-blur-sm border-t border-slate-200 dark:border-slate-800 print:hidden"
    >
      <iframe
        title="Advertisement"
        width={320}
        height={50}
        scrolling="no"
        referrerPolicy="strict-origin-when-cross-origin"
        srcDoc={BANNER_SRC_DOC}
        className="w-[320px] h-[50px] max-w-full border-0 block bg-transparent overflow-hidden shrink-0"
      />
    </aside>
  );
});
