import React, { useState, useEffect, useRef } from "react";
let adsenseLoaded = false;
let adsenseLoading = false;

const AdSense = () => {
  useEffect(() => {
    if (adsenseLoaded || adsenseLoading) return;

    const existing = document.querySelector(
      'script[src*="pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"]'
    );

    if (existing) {
      if (window.adsbygoogle) {
        adsenseLoaded = true;
        return;
      }
      adsenseLoading = true;
      existing.addEventListener('load', () => {
        adsenseLoaded = true;
        adsenseLoading = false;
      });
      return;
    }

    // Fallback
    adsenseLoading = true;
    const script = document.createElement("script");
    script.src = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-2881807085062922";
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onload = () => {
      adsenseLoaded = true;
      adsenseLoading = false;
    };
    document.head.appendChild(script);
  }, []);

  return null;
};

// Ad Unit
export const AdUnit = ({ slot, format = "auto", responsive = true, className = "", delay = 0 }) => {
  const adRef = useRef(null);
  const [shouldRender, setShouldRender] = useState(delay === 0);
  const [pushed, setPushed] = useState(false);
  const [hasAd, setHasAd] = useState(false);
  const checkIntervalRef = useRef(null);
  const timeoutRef = useRef(null);

  // delayed rendering for slow content
  useEffect(() => {
    if (delay > 0) {
      const timer = setTimeout(() => {
        setShouldRender(true);
      }, delay);

      return () => clearTimeout(timer);
    }
  }, [delay]);

  // Check if ad loaded
  const checkAdLoaded = () => {
    if (!adRef.current) return false;

    const ins = adRef.current.querySelector('ins.adsbygoogle');
    if (!ins) return false;

    const iframe = ins.querySelector('iframe');
    if (iframe) {
      const iframeWidth = iframe.offsetWidth;
      const iframeHeight = iframe.offsetHeight;

      if (iframeWidth > 0 && iframeHeight > 0) {
        setHasAd(true);

        if (ins) {
          ins.setAttribute('data-ad-status', 'filled');
        }
        return true;
      }
    }

    return false;
  };

  // Initialize ad
  useEffect(() => {
    if (!shouldRender || !adRef.current || pushed || !adsenseLoaded) return;

    if (checkIntervalRef.current) {
      clearInterval(checkIntervalRef.current);
      checkIntervalRef.current = null;
    }
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }

    const timer = setTimeout(() => {
      try {
        adRef.current.innerHTML = '';
        const label = document.createElement('div');
        label.className = 'ad-label';
        label.textContent = 'Advertisement';
        label.style.display = 'none';
        adRef.current.appendChild(label);

        const ins = document.createElement('ins');
        ins.className = 'adsbygoogle';
        ins.style.display = 'block';
        ins.style.textAlign = 'center';
        ins.setAttribute('data-ad-client', 'ca-pub-2881807085062922');
        ins.setAttribute('data-ad-slot', slot);
        ins.setAttribute('data-ad-format', format);
        ins.setAttribute('data-full-width-responsive', responsive.toString());
        ins.setAttribute('data-ad-status', 'unfilled');

        adRef.current.appendChild(ins);

        // Push the ad
        (window.adsbygoogle = window.adsbygoogle || []).push({});
        setPushed(true);

        checkIntervalRef.current = setInterval(() => {
          const loaded = checkAdLoaded();
          if (loaded) {
            const label = adRef.current?.querySelector('.ad-label');
            if (label) {
              label.style.display = 'block';
            }
            clearInterval(checkIntervalRef.current);
            checkIntervalRef.current = null;
          }
        }, 500);

        timeoutRef.current = setTimeout(() => {
          if (checkIntervalRef.current) {
            clearInterval(checkIntervalRef.current);
            checkIntervalRef.current = null;
          }

          if (!hasAd && adRef.current) {
            adRef.current.classList.add('ad-empty');
          }
        }, 8000);

      } catch (e) {
        console.warn("AdSense push error:", e);
        setTimeout(() => {
          try {
            (window.adsbygoogle = window.adsbygoogle || []).push({});
            setPushed(true);
          } catch (retryError) {
            console.warn("AdSense retry failed:", retryError);

            if (adRef.current) {
              adRef.current.classList.add('ad-empty');
            }
          }
        }, 2000);
      }
    }, 100);

    return () => {
      clearTimeout(timer);
      if (checkIntervalRef.current) {
        clearInterval(checkIntervalRef.current);
        checkIntervalRef.current = null;
      }
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    };
  }, [shouldRender, slot, format, responsive, pushed]);

  if (!shouldRender) {
    return null;
  }

  return <div ref={adRef} className={`ad-container ${className}`} />;
};

// Header Ad
export const HeaderAd = () => {
  const [shouldShow, setShouldShow] = useState(true);
  const adRef = useRef(null);

  useEffect(() => {
    const checkInterval = setInterval(() => {
      if (adRef.current) {
        const hasIframe = adRef.current.querySelector('iframe');
        if (!hasIframe) {
          setShouldShow(false);
          clearInterval(checkInterval);
        } else {
          clearInterval(checkInterval);
        }
      }
    }, 1000);

    setTimeout(() => clearInterval(checkInterval), 8000);

    return () => clearInterval(checkInterval);
  }, []);
  return (
    <div className={`w-full bg-gray-50 py-2 ${!shouldShow ? 'ad-empty' : ''}`} ref={adRef}>
      <div className="container mx-auto px-4 text-center">
        <AdUnit slot="8847382989" format="auto" />
      </div>
    </div>
  );
};

// Sidebar Ad
export const SidebarAd = () => {
  const [shouldShow, setShouldShow] = useState(true);
  const adRef = useRef(null);

  useEffect(() => {
    const checkInterval = setInterval(() => {
      if (adRef.current) {
        const hasIframe = adRef.current.querySelector('iframe');
        if (!hasIframe) {
          setShouldShow(false);
          clearInterval(checkInterval);
        } else {
          clearInterval(checkInterval);
        }
      }
    }, 1000);

    setTimeout(() => clearInterval(checkInterval), 8000);

    return () => clearInterval(checkInterval);
  }, []);

  return (
    <div className={`sticky top-4 ${!shouldShow ? 'ad-empty' : ''}`} ref={adRef}>
      <AdUnit slot="8847382989" format="auto" />
    </div>
  );
};

// In-Content Ad
export const InContentAd = ({ priority = 'normal' }) => {
  const delay = priority === 'high' ? 0 : priority === 'medium' ? 500 : 1000;
  const [shouldShow, setShouldShow] = useState(true);
  const adRef = useRef(null);

  useEffect(() => {
    const checkInterval = setInterval(() => {
      if (adRef.current) {
        const hasIframe = adRef.current.querySelector('iframe');
        if (!hasIframe) {
          setShouldShow(false);
          clearInterval(checkInterval);
        } else {
          clearInterval(checkInterval);
        }
      }
    }, 1000);

    setTimeout(() => clearInterval(checkInterval), 8000);

    return () => clearInterval(checkInterval);
  }, []);

  return (
    <div className={`my-8 text-center ${!shouldShow ? 'ad-empty' : ''}`} ref={adRef}>
      <AdUnit slot="8847382989" format="auto" delay={delay} />
    </div>
  );
};

export const ProgressiveAdLoader = ({ count = 3, className = "" }) => {
  const [loadedCount, setLoadedCount] = useState(1);
  const [visibleAds, setVisibleAds] = useState({});

  useEffect(() => {
    if (loadedCount < count) {
      const timer = setTimeout(() => {
        setLoadedCount(prev => prev + 1);
      }, 1000);

      return () => clearTimeout(timer);
    }
  }, [loadedCount, count]);

  const handleAdVisibility = (index, isVisible) => {
    setVisibleAds(prev => ({
      ...prev,
      [index]: isVisible
    }));
  };

  return (
    <div className={className}>
      {Array.from({ length: loadedCount }).map((_, i) => (
        <InContentAd key={i} priority={i === 0 ? 'high' : 'low'} />
      ))}
    </div>
  );
};

export default AdSense;