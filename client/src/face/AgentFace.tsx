import { useEffect, useRef, useState } from "react";
import { CHARACTERS, type CharacterId } from "../characters";
import type { FaceController } from "./FaceController";
import { FaceRig } from "./FaceRig";
import { FrameRig } from "./FrameRig";
import { RobotRig } from "./RobotRig";
import { BUNDLES } from "./rigBundle";

type Props = { characterId: CharacterId; onReady: (rig: FaceController | null) => void; label: string };

export function AgentFace({ characterId, onReady, label }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState(false);

  useEffect(() => {
    let disposed = false;
    let rig: FaceController | null = null;
    setLive(false);
    try {
      // Мила — банк живых кадров (настоящий объём при повороте), Вера — mesh,
      // персонаж без бандла — 2D-патчи RobotRig.
      rig =
        characterId === "mila"
          ? new FrameRig(ref.current!)
          : BUNDLES[characterId]
            ? new FaceRig(ref.current!, BUNDLES[characterId])
            : new RobotRig(ref.current!);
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
  }, [characterId, onReady]);

  return (
    <div className="face-media" role="img" aria-label={label}>
      <img src={CHARACTERS[characterId].portrait} alt="" />
      <canvas ref={ref} style={{ opacity: live ? 1 : 0 }} />
    </div>
  );
}
