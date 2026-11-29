"""Draws a training run's learning curve from its log.csv: python training/plot.py training/runs"""

import csv
import os
import sys

import matplotlib

matplotlib.use('Agg')
import matplotlib.pyplot as plt  # noqa: E402

run = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'runs')
rows = list(csv.DictReader(open(os.path.join(run, 'log.csv'))))
steps = [int(r['steps']) / 1e6 for r in rows]
fig, axes = plt.subplots(1, 3, figsize=(13, 3.6))
for ax, key, title in zip(axes, ['ep_return', 'ep_xp', 'ep_length'], ['Reward a life', 'XP gained a life', 'Decisions a life (0.1 s each)']):
    ax.plot(steps, [float(r[key]) for r in rows], color='#2a9d8f', linewidth=1.8)
    ax.set_title(title)
    ax.set_xlabel('decisions trained on (millions)')
    ax.grid(alpha=0.3)
fig.suptitle('Gobble Grove bots learning with PPO')
fig.tight_layout()
path = os.path.join(run, 'learning_curve.png')
fig.savefig(path, dpi=120)
print('wrote', path)
