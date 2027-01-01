import { useEffect, useState } from "react";

/**
 * The real desktop app on sample data, in a frame of its own so its styles and its window size
 * stay its own. motion.ts tells it what to act out.
 */
export function LiveApp() {
  // The app is most of the page's weight, so the page itself goes first.
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const t = setTimeout(() => setSrc("/live.html"), 400);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="app-window" data-app>
      <iframe src={src} title="Matter, running on sample data" tabIndex={-1} />
    </div>
  );
}
