import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from symbolic_recreation.humming import SAMPLE_RATE, melody_notes, mix_layers, synthesize_humming


class HummingTests(unittest.TestCase):
    def test_preserves_a_known_melody_and_its_silent_gaps(self):
        notes = [{"start": 0.2, "end": 1.0, "pitch": 69},
                 {"start": 1.3, "end": 2.0, "pitch": 72}]
        audio = synthesize_humming(notes, frames=SAMPLE_RATE * 3)
        self.assertEqual(audio.shape, (SAMPLE_RATE * 3, 2))
        self.assertEqual(float(np.max(np.abs(audio[:int(.2 * SAMPLE_RATE)]))), 0)
        self.assertEqual(float(np.max(np.abs(audio[int(1.01 * SAMPLE_RATE):int(1.29 * SAMPLE_RATE)]))), 0)
        for start, end, expected in [(.3, .9, 440), (1.4, 1.9, 523.251)]:
            section = audio[int(start * SAMPLE_RATE):int(end * SAMPLE_RATE), 0]
            frequencies = np.fft.rfftfreq(len(section), 1 / SAMPLE_RATE)
            measured = frequencies[np.argmax(np.abs(np.fft.rfft(section)))]
            self.assertAlmostEqual(measured, expected, delta=3)

    def test_extracts_a_pitch_without_reusing_source_samples(self):
        time = np.arange(SAMPLE_RATE * 4) / SAMPLE_RATE
        source = .2 * np.sin(2 * np.pi * 440 * time)
        notes = melody_notes(source, SAMPLE_RATE)
        self.assertGreater(sum(n["end"] - n["start"] for n in notes), 3)
        self.assertTrue(all(note["pitch"] == 69 for note in notes))
        rendered = synthesize_humming(notes, frames=SAMPLE_RATE * 4)
        self.assertGreater(float(np.max(np.abs(rendered))), 0)
        self.assertFalse(np.array_equal(rendered[:, 0], source))

    def test_silence_cannot_be_released_as_a_melody(self):
        with self.assertRaisesRegex(ValueError, "Too little reliable melody"):
            melody_notes(np.zeros(16_000 * 4), 16_000)

    def test_humming_is_audible_and_every_progressive_mix_has_headroom(self):
        time = np.arange(SAMPLE_RATE) / SAMPLE_RATE
        backing = np.column_stack([np.sin(2 * np.pi * 220 * time)] * 2)
        humming = np.column_stack([np.sin(2 * np.pi * 440 * time)] * 2)
        mixed, _ = mix_layers([backing * .001, humming * .9], ["bass", "lead"])
        self.assertLessEqual(float(np.max(np.abs(np.cumsum(np.stack(mixed), axis=0)))), .890001)
        self.assertGreater(float(np.sqrt(np.mean(mixed[1] ** 2))), float(np.sqrt(np.mean(mixed[0] ** 2))))


if __name__ == "__main__":
    unittest.main()
