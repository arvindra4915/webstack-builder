import { useEffect, useRef } from 'react';

export function AdsterraBanner() {
  const containerRef = useRef(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Clear first to prevent duplicate ads in React StrictMode
    container.innerHTML = '';

    const configScript = document.createElement('script');
    configScript.type = 'text/javascript';
    configScript.text = `
      window.atOptions = {
        'key' : 'd32c444a419c07b3b622dadf02e9550e',
        'format' : 'iframe',
        'height' : 50,
        'width' : 320,
        'params' : {}
      };
    `;

    const adScript = document.createElement('script');
    adScript.type = 'text/javascript';
    adScript.setAttribute('data-cfasync', 'false');
    adScript.src = 'https://bauval.org/22/d32c444a419c07b3b622dadf02e9550e';

    container.appendChild(configScript);
    container.appendChild(adScript);

    return () => {
      container.innerHTML = '';
    };
  }, []);

  return (
    <div
      className="fixed left-0 right-0 bottom-[calc(56px+env(safe-area-inset-bottom,0px))] lg:bottom-0 w-full h-[56px] bg-white border-t border-slate-200 flex items-center justify-center z-[35] print:hidden"
    >
      <div
        ref={containerRef}
        className="w-[320px] h-[50px] flex items-center justify-center overflow-hidden"
      />
    </div>
  );
}

export default AdsterraBanner;
