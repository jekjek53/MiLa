"""РџСЂРѕРІРµСЂРєР° РѕРіСЂР°РЅРёС‡РёС‚РµР»СЏ РЅРµРїСЂРµСЂС‹РІРЅРѕР№ СЂРµРїР»РёРєРё РІ VAD (Р±РµР· СЂРµР°Р»СЊРЅРѕРіРѕ Р·РІСѓРєР°).

Silero РїРѕРґРјРµРЅСЏРµС‚СЃСЏ РЅР° РєРѕРЅСЃС‚Р°РЅС‚Сѓ СѓРІРµСЂРµРЅРЅРѕСЃС‚Рё/РіСЂРѕРјРєРѕСЃС‚Рё, С‡С‚РѕР±С‹ В«СЂРµС‡СЊВ» С€Р»Р°
РЅРµРїСЂРµСЂС‹РІРЅРѕ вЂ” СЂРѕРІРЅРѕ С‚Рѕ, С‡С‚Рѕ РґРµР»Р°РµС‚ С„РѕРЅРѕРІР°СЏ РјСѓР·С‹РєР°. РћС‚РґРµР»СЊРЅРѕ РїСЂРѕРІРµСЂСЏРµС‚СЃСЏ
РіРёСЃС‚РµСЂРµР·РёСЃ: РєРѕСЂРѕС‚РєРёРµ РїР°СѓР·С‹ QUIET РЅРµ СЃР±СЂР°СЃС‹РІР°СЋС‚ С‚Р°Р№РјРµСЂ, РґР»РёРЅРЅС‹Рµ вЂ” СЃР±СЂР°СЃС‹РІР°СЋС‚.
"""

import time
from unittest.mock import patch

from pipecat.audio.vad import silero
from pipecat.audio.vad.vad_analyzer import VADAnalyzer, VADState

import max_speech_vad

CHUNK = b"\x00" * 512 * 2


def make_vad(**kwargs) -> max_speech_vad.CappedSileroVADAnalyzer:
    vad = max_speech_vad.CappedSileroVADAnalyzer(**kwargs)
    vad.set_sample_rate(16000)
    return vad


def test_continuous_speech_capped() -> None:
    with (
        patch.object(silero.SileroVADAnalyzer, "voice_confidence", return_value=1.0),
        patch.object(VADAnalyzer, "_get_smoothed_volume", return_value=1.0),
    ):
        vad = make_vad(max_speech_secs=0.4, quiet_hold_secs=0.3)
        states = []
        started = time.monotonic()
        while time.monotonic() - started < 1.5:
            states.append(vad._run_analyzer(b"\x00" * vad._vad_frames_num_bytes))
            time.sleep(0.03)

    quiet_after_speech = next(
        (
            index
            for index, state in enumerate(states)
            if state == VADState.QUIET and VADState.SPEAKING in states[:index]
        ),
        None,
    )
    print(f"continuous: frames={len(states)} quiet_at={quiet_after_speech}")
    assert quiet_after_speech is not None, "Р»РёРјРёС‚ РЅРµ Р·Р°СЃС‚Р°РІРёР» VAD Р·Р°РјРѕР»С‡Р°С‚СЊ"


def run_cycled(
    *,
    max_speech_secs: float,
    quiet_reset_secs: float,
    speech_secs: float,
    quiet_secs: float,
    duration: float,
) -> max_speech_vad.CappedSileroVADAnalyzer:
    """Р§РµСЂРµРґСѓРµС‚ В«СЂРµС‡СЊВ» Рё РїР°СѓР·Сѓ; РїР°СѓР·Р° РїСЂРѕР±СѓР¶РґР°РµС‚ С‚РёС€РёРЅСѓ РґРѕР»СЊС€Рµ stop_secs."""
    confidence = {"value": 1.0}
    cycle = speech_secs + quiet_secs

    def fake_confidence(_self, _buffer):
        return confidence["value"]

    with (
        patch.object(silero.SileroVADAnalyzer, "voice_confidence", fake_confidence),
        patch.object(VADAnalyzer, "_get_smoothed_volume", return_value=1.0),
    ):
        vad = make_vad(
            max_speech_secs=max_speech_secs,
            quiet_reset_secs=quiet_reset_secs,
            quiet_hold_secs=0.3,
        )
        started = time.monotonic()
        while time.monotonic() - started < duration:
            phase = (time.monotonic() - started) % cycle
            confidence["value"] = 1.0 if phase < speech_secs else 0.0
            vad._run_analyzer(b"\x00" * vad._vad_frames_num_bytes)
            time.sleep(0.03)
    return vad


def test_short_quiet_blips_do_not_reset() -> None:
    """РџР°СѓР·С‹ РєРѕСЂРѕС‡Рµ quiet_reset_secs РЅРµ РґРѕР»Р¶РЅС‹ РѕС‚РјРµРЅСЏС‚СЊ С‚Р°Р№РјРµСЂ."""
    vad = run_cycled(
        max_speech_secs=1.0,
        quiet_reset_secs=0.6,
        speech_secs=0.25,
        quiet_secs=0.35,
        duration=2.5,
    )
    fired = vad._hold_until > 0
    print(f"short blips: capped={fired}")
    assert fired, "РєРѕСЂРѕС‚РєРёРµ РїР°СѓР·С‹ СЃР±СЂР°СЃС‹РІР°Р»Рё С‚Р°Р№РјРµСЂ вЂ” Р»РёРјРёС‚ РЅРµ СЃСЂР°Р±РѕС‚Р°Р»"


def test_long_quiet_resets_timer() -> None:
    """РџР°СѓР·Р° РґР»РёРЅРЅРµРµ quiet_reset_secs РґРѕР»Р¶РЅР° РЅР°С‡РёРЅР°С‚СЊ СЂРµРїР»РёРєСѓ Р·Р°РЅРѕРІРѕ."""
    vad = run_cycled(
        max_speech_secs=1.0,
        quiet_reset_secs=0.6,
        speech_secs=0.25,
        quiet_secs=1.15,
        duration=3.2,
    )
    fired = vad._hold_until > 0
    print(f"long quiet: capped={fired}")
    assert not fired, "РґР»РёРЅРЅР°СЏ РїР°СѓР·Р° РЅРµ СЃР±СЂРѕСЃРёР»Р° С‚Р°Р№РјРµСЂ вЂ” Р»РёРјРёС‚ СЃСЂР°Р±РѕС‚Р°Р» Р·СЂСЏ"


def main() -> None:
    test_continuous_speech_capped()
    test_short_quiet_blips_do_not_reset()
    test_long_quiet_resets_timer()
    print("ok: РѕРіСЂР°РЅРёС‡РёС‚РµР»СЊ СЂРµРїР»РёРєРё РІРµРґС‘С‚ СЃРµР±СЏ РїРѕ РїР»Р°РЅСѓ")


if __name__ == "__main__":
    main()

