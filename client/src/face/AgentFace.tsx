import { useEffect, useRef, useState } from "react";
import { CHARACTERS } from "../characters";
import type { FaceController } from "./FaceController";
import { FrameRig } from "./FrameRig";

type Props = { onReady: (rig: FaceController | null) => void; label: string };

export function AgentFace({ onReady, label }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState(false);

  useEffect(() => {
    let disposed = false;
    let rig: FaceController | null = null;
    setLive(false);
    try {
      // Единственный путь — банк живых кадров Милы; mesh и патчи удалены
      // вместе с Верой (запасные пути больше не нужны).
      rig = new FrameRig(ref.current!);
      const instance = rig;
      instance.start()
        .then(() => {
          if (disposed) return;
          setLive(true);
          onReady(instance);
        })
        .catch(() => {
          if (!disposed) setLive(false); // static portrait remains available
        });
    } catch {
      setLive(false);
    }
    return () => {
      disposed = true;
      rig?.dispose();
      onReady(null);
    };
  }, [onReady]);

  return (
    <div className="face-media" role="img" aria-label={label}>
      <img src={CHARACTERS.mila.portrait} alt="" />
      <canvas ref={ref} style={{ opacity: live ? 1 : 0 }} />
    </div>
  );
}
