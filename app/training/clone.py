"""Behaviour cloning: teaches a policy network to choose as the rule-driven bots do.

`gym -demos FILE` records what the rule-driven bots see and choose (app/websocket/demos.go). This trains the policy
network on it as a classifier: for each observation, the same way to go, boost, skill, dive and aim as the bot chose. The
moments a predator was near count more (--threat-weight), since that is where the rule bots' hiding shows and where
learned bots have been worst. The result is a checkpoint train.py can go on from with PPO (--init), and a policy.json.

    ./training/gym -demos demos.bin -samples 600000
    python training/clone.py demos.bin --out training/clone
"""

import argparse
import os

import numpy as np
import torch

import train

DIVERS = 85  # the observation's "can ever dive" number: the dive choice only counts for divers


def load(path):
    with open(path, 'rb') as f:
        if f.read(4) != b'DEM2':
            raise ValueError('not a demonstrations file, or one from another version: record it again')
        d = int(np.frombuffer(f.read(4), dtype='<i4')[0])
        rows = np.frombuffer(f.read(), dtype=np.dtype([('obs', '<f4', (d,)), ('act', 'u1', (len(train.HEADS),)), ('threat', 'u1')]))
    return d, rows


def losses(policy, obs, act):
    """Each sample's loss: how unlikely the network finds the bot's choices (the dive choice only for divers)."""
    dists = train.heads(policy(obs))
    loss = sum(-dists[i].log_prob(act[:, i]) for i in (0, 1, 2, 4))
    return loss - dists[3].log_prob(act[:, 3]) * obs[:, DIVERS]


def main():
    p = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    p.add_argument('demos')
    p.add_argument('--init', help='a checkpoint.pt to start from (its value network is kept for PPO)')
    p.add_argument('--epochs', type=int, default=6)
    p.add_argument('--batch', type=int, default=4096)
    p.add_argument('--lr', type=float, default=1e-3)
    p.add_argument('--threat-weight', type=float, default=4.0, help='how much more the moments a predator was near count')
    p.add_argument('--out', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'clone'))
    p.add_argument('--seed', type=int, default=1)
    args = p.parse_args()
    torch.manual_seed(args.seed)
    os.makedirs(args.out, exist_ok=True)
    d, rows = load(args.demos)
    obs = torch.as_tensor(np.ascontiguousarray(rows['obs']))
    act = torch.as_tensor(rows['act'].astype(np.int64))
    threat = torch.as_tensor(rows['threat'].astype(np.float32))
    n = len(rows)
    print(f'{n} samples; a predator near in {threat.mean().item():.1%}; stop {(act[:, 0] == 8).float().mean().item():.1%}, '
          f'boost {act[:, 1].float().mean().item():.1%}, skill {act[:, 2].float().mean().item():.1%}, '
          f'under water {(act[:, 3].float() * obs[:, DIVERS]).sum().item() / max(1, obs[:, DIVERS].sum().item()):.1%} of divers\' time')
    order = torch.randperm(n)
    val, tr = order[: n // 20], order[n // 20:]
    policy = train.mlp([d, 64, 64, sum(train.HEADS)], 0.01)
    value = train.mlp([d, 64, 64, 1], 1.0)
    if args.init:
        saved = torch.load(args.init)
        train.widen(policy, saved['policy'])
        train.widen(value, saved['value'])
    opt = torch.optim.Adam(policy.parameters(), lr=args.lr)
    weight = 1 + (args.threat_weight - 1) * threat
    for epoch in range(args.epochs):
        perm = tr[torch.randperm(len(tr))]
        for s in range(0, len(perm), args.batch):
            idx = perm[s:s + args.batch]
            loss = (losses(policy, obs[idx], act[idx]) * weight[idx]).sum() / weight[idx].sum()
            opt.zero_grad()
            loss.backward()
            opt.step()
        with torch.no_grad():
            logits = policy(obs[val])
            dists = train.heads(logits)
            guess = torch.stack([dist.probs.argmax(1) for dist in dists], 1)
            right = (guess == act[val]).float()
            near = threat[val] > 0
            print(f'epoch {epoch + 1}: loss {losses(policy, obs[val], act[val]).mean().item():.3f}, matches the bots: '
                  f'move {right[:, 0].mean().item():.1%} ({right[near, 0].mean().item():.1%} with a predator near), '
                  f'boost {right[:, 1].mean().item():.1%}, skill {right[:, 2].mean().item():.1%}, aim {right[:, 4].mean().item():.1%}', flush=True)
    train.export(policy, d, 0, os.path.join(args.out, 'policy.json'), obs[:8].numpy().copy())
    torch.save({'policy': policy.state_dict(), 'value': value.state_dict()}, os.path.join(args.out, 'checkpoint.pt'))
    print('wrote', os.path.join(args.out, 'policy.json'))


if __name__ == '__main__':
    main()
