"""Trains Gobble Grove's learned bots with PPO, offline.

The game runs in Go: `cmd/gym` is a headless arena (app/websocket/gym.go) with agents among the usual rule-driven
bots, stepped as fast as the CPU allows. This script starts a few gyms, plays every agent with one shared network
(parameter sharing: the agents learn from each other's lives, and play against each other and the rule bots), and
improves the network with PPO (clipped policy gradient, a separate value network, GAE). Every so often it writes the
network as JSON in the shape app/websocket/policy.go reads; copy the result to app/websocket/policy.json to build it
into the server.

    cd app
    go build -o training/gym ./cmd/gym
    python training/train.py --minutes 30

It needs numpy and PyTorch (training/requirements.txt). A CPU is plenty: the network is two layers of 64.
"""

import argparse
import csv
import json
import os
import struct
import subprocess
import time

import numpy as np
import torch
from torch import nn

MOVE, BOOST, SKILL, DIVE, AIM = 9, 2, 2, 2, 5  # the five choices, as policy.go makes them
HEADS = (MOVE, BOOST, SKILL, DIVE, AIM)


class Gym:
    """One gym process: send it the agents' actions, then read what came of them."""

    def __init__(self, path, agents, seed, extra):
        self.proc = subprocess.Popen([path, '-agents', str(agents), '-seed', str(seed)] + extra,
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        if self._read(4) != b'GYM2':
            raise RuntimeError('not a gym, or one from another version: rebuild it')
        self.n, self.obs_size = struct.unpack('<ii', self._read(8))

    def _read(self, size):
        data = self.proc.stdout.read(size)
        if len(data) != size:
            raise RuntimeError('the gym stopped')
        return data

    def recv(self):
        n, d = self.n, self.obs_size
        obs = np.frombuffer(self._read(n * d * 4), dtype='<f4').reshape(n, d)
        reward = np.frombuffer(self._read(n * 4), dtype='<f4')
        done = np.frombuffer(self._read(n), dtype='u1')
        xp = np.frombuffer(self._read(n * 4), dtype='<f4')
        tiers = np.frombuffer(self._read(n), dtype='u1')  # gained this life
        return obs, reward, done, xp, tiers

    def send(self, actions):
        self.proc.stdin.write(actions.astype('u1').tobytes())
        self.proc.stdin.flush()

    def close(self):
        self.proc.stdin.close()
        self.proc.wait()


def mlp(sizes, last_gain):
    layers = []
    for i in range(len(sizes) - 1):
        lin = nn.Linear(sizes[i], sizes[i + 1])
        nn.init.orthogonal_(lin.weight, last_gain if i == len(sizes) - 2 else np.sqrt(2))
        nn.init.zeros_(lin.bias)
        layers.append(lin)
        if i < len(sizes) - 2:
            layers.append(nn.Tanh())
    return nn.Sequential(*layers)


def widen(model, saved):
    """Loads a checkpoint into a network that may be wider than it was: one with more observation numbers (added at
    the end, so the first layer gains input columns, which start at zero and so change nothing) or more choices (added
    at the end, so the last layer gains output rows, which keep their small new weights). What was learned is kept."""
    state = model.state_dict()
    for name, old in saved.items():
        new = state[name]
        if new.shape == old.shape:
            new.copy_(old)
            continue
        if new.dim() == 2 and new.shape[1] > old.shape[1]:  # more inputs: the new ones count for nothing yet
            new[:, old.shape[1]:] = 0
        block = tuple(slice(0, min(a, b)) for a, b in zip(new.shape, old.shape))
        new[block] = old[block]
    model.load_state_dict(state)


def heads(logits):
    """The logits split into one categorical distribution a choice."""
    out, at = [], 0
    for size in HEADS:
        out.append(torch.distributions.Categorical(logits=logits[:, at:at + size]))
        at += size
    return out


def export(policy, obs_size, steps, path, sample_obs):
    """Writes the policy network as policy.go reads it, and beside it a few observations with the logits it gives
    for them, so a Go test can check it computes the same."""
    layers = []
    for m in policy:
        if isinstance(m, nn.Linear):
            w = m.weight.detach().cpu().numpy().astype(np.float32)
            layers.append({'in': w.shape[1], 'out': w.shape[0], 'w': [round(float(v), 6) for v in w.reshape(-1)],
                           'b': [round(float(v), 6) for v in m.bias.detach().cpu().numpy()]})
    with open(path, 'w') as f:
        json.dump({'obs': obs_size, 'steps': steps, 'layers': layers}, f, separators=(',', ':'))
    with torch.no_grad():
        logits = policy(torch.as_tensor(sample_obs)).numpy()
    with open(path.replace('.json', '_check.json'), 'w') as f:
        json.dump({'obs': sample_obs.tolist(), 'logits': logits.tolist()}, f)


def main():
    p = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    here = os.path.dirname(os.path.abspath(__file__))
    p.add_argument('--gym', default=os.path.join(here, 'gym'), help='the gym binary (go build -o training/gym ./cmd/gym)')
    p.add_argument('--envs', type=int, default=3, help='gyms to run at once')
    p.add_argument('--agents', type=int, default=64, help='learning agents in each gym')
    p.add_argument('--rollout', type=int, default=128, help='steps each gym plays between updates')
    p.add_argument('--minutes', type=float, default=30, help='how long to train')
    p.add_argument('--lr', type=float, default=3e-4)
    p.add_argument('--gamma', type=float, default=0.99)
    p.add_argument('--lam', type=float, default=0.95)
    p.add_argument('--clip', type=float, default=0.2)
    p.add_argument('--epochs', type=int, default=4)
    p.add_argument('--minibatch', type=int, default=4096)
    p.add_argument('--entropy', type=float, default=0.01)
    p.add_argument('--max-steps', type=int, help="steps before an agent's life is cut short (the gym's default if not given)")
    p.add_argument('--death', type=float, help="the penalty for dying (the gym's default if not given)")
    p.add_argument('--hurt', type=float, help="the penalty for losing all its health (the gym's default if not given)")
    p.add_argument('--tier', type=float, help="the reward for each tier evolved up (the gym's default if not given)")
    p.add_argument('--kill', type=float, help="the reward for each creature eaten, times what it was worth (the gym's default if not given)")
    p.add_argument('--hit', type=float, help="the reward for each whole max health of others' taken away (the gym's default if not given)")
    p.add_argument('--still', type=float, help="the penalty for each step hardly moving without hiding (the gym's default if not given)")
    p.add_argument('--hide', type=float, help="the reward for each step out of reach of every predator near it (the gym's default if not given)")
    p.add_argument('--hunger', type=float, help="the penalty for each step with an empty hunger bar and no predator near (the gym's default if not given)")
    p.add_argument('--mintier', type=int, help='the lowest tier agents are born at, counting from 0')
    p.add_argument('--maxtier', type=int, help='the highest: an agent that evolves past it ends its life (3 trains the small creatures\' policy)')
    p.add_argument('--init', help='a checkpoint.pt to train on from, rather than starting afresh')
    p.add_argument('--demos', help="rule bots' demonstrations (gym -demos) to keep imitating while PPO goes on (see clone.py)")
    p.add_argument('--bc-coef', type=float, default=0.5, help='how much imitating the demonstrations counts at first')
    p.add_argument('--bc-end', type=float, default=0.05, help='and at the end: it fades between the two over the run')
    p.add_argument('--bc-batch', type=int, default=2048)
    p.add_argument('--out', default=os.path.join(here, 'runs'), help='where to write policies and the log')
    p.add_argument('--seed', type=int, default=1)
    p.add_argument('--threads', type=int, default=1, help="PyTorch's threads (leave the rest of the CPU to the gyms)")
    args = p.parse_args()
    torch.manual_seed(args.seed)
    torch.set_num_threads(args.threads)
    os.makedirs(args.out, exist_ok=True)

    extra = []
    for flag, v in (('-max', args.max_steps), ('-death', args.death), ('-hurt', args.hurt), ('-tier', args.tier), ('-hide', args.hide), ('-kill', args.kill), ('-hit', args.hit), ('-still', args.still), ('-hunger', args.hunger),
                    ('-mintier', args.mintier), ('-maxtier', args.maxtier)):
        if v is not None:
            extra += [flag, str(v)]
    gyms = [Gym(args.gym, args.agents, args.seed * 100 + i, extra) for i in range(args.envs)]
    n, d = sum(g.n for g in gyms), gyms[0].obs_size
    policy = mlp([d, 64, 64, sum(HEADS)], 0.01)
    value = mlp([d, 64, 64, 1], 1.0)
    if args.init:
        saved = torch.load(args.init)
        widen(policy, saved['policy'])
        widen(value, saved['value'])  # its scale may be for other rewards: it relearns quickly
    opt = torch.optim.Adam(list(policy.parameters()) + list(value.parameters()), lr=args.lr, eps=1e-5)

    def recv_all():
        parts = [g.recv() for g in gyms]
        return [np.concatenate([part[k] for part in parts]) for k in range(5)]

    obs, _, _, _, _ = recv_all()
    T = args.rollout
    buf_obs = np.zeros((T, n, d), np.float32)
    buf_act = np.zeros((T, n, len(HEADS)), np.int64)
    buf_logp = np.zeros((T, n), np.float32)
    buf_val = np.zeros((T, n), np.float32)
    buf_rew = np.zeros((T, n), np.float32)
    buf_done = np.zeros((T, n), np.float32)
    ep_ret = np.zeros(n)
    ep_len = np.zeros(n)
    finished = []  # (return, length, xp, tiers gained) of lives that ended
    log = open(os.path.join(args.out, 'log.csv'), 'w', newline='')
    out = csv.writer(log)
    out.writerow(['update', 'steps', 'minutes', 'ep_return', 'ep_length', 'ep_xp', 'ep_tiers', 'entropy', 'approx_kl', 'clip_frac', 'value_loss', 'samples_per_s'])
    start = time.time()
    steps, update = 0, 0
    sample_obs = obs[:8].copy()
    demos = None
    if args.demos:
        import clone  # beside this file
        _, rows = clone.load(args.demos)
        demos = (torch.as_tensor(np.ascontiguousarray(rows['obs'])), torch.as_tensor(rows['act'].astype(np.int64)),
                 1 + 3 * torch.as_tensor(rows['threat'].astype(np.float32)))  # moments a predator was near count 4 times
    while time.time() - start < args.minutes * 60:
        done_share = min(1.0, (time.time() - start) / (args.minutes * 60))
        bc_coef = args.bc_coef + (args.bc_end - args.bc_coef) * done_share
        update += 1
        t0 = time.time()
        for t in range(T):
            with torch.no_grad():
                o = torch.as_tensor(obs)
                dists = heads(policy(o))
                act = torch.stack([dist.sample() for dist in dists], 1)
                logp = sum(dist.log_prob(act[:, i]) for i, dist in enumerate(dists))
                buf_val[t] = value(o).squeeze(1).numpy()
            buf_obs[t], buf_act[t], buf_logp[t] = obs, act.numpy(), logp.numpy()
            at = 0
            for g in gyms:
                g.send(buf_act[t, at:at + g.n])
                at += g.n
            obs, rew, done, xp, tier = recv_all()
            buf_rew[t], buf_done[t] = rew, done
            ep_ret += rew
            ep_len += 1
            for i in np.nonzero(done)[0]:
                finished.append((ep_ret[i], ep_len[i], xp[i], tier[i]))
                ep_ret[i], ep_len[i] = 0, 0
        steps += T * n
        # advantages, by GAE
        with torch.no_grad():
            last = value(torch.as_tensor(obs)).squeeze(1).numpy()
        adv = np.zeros((T, n), np.float32)
        gae = np.zeros(n, np.float32)
        for t in reversed(range(T)):
            nxt = last if t == T - 1 else buf_val[t + 1]
            live = 1.0 - buf_done[t]
            delta = buf_rew[t] + args.gamma * nxt * live - buf_val[t]
            gae = delta + args.gamma * args.lam * live * gae
            adv[t] = gae
        ret = adv + buf_val
        b_obs = torch.as_tensor(buf_obs.reshape(-1, d))
        b_act = torch.as_tensor(buf_act.reshape(-1, len(HEADS)))
        b_logp = torch.as_tensor(buf_logp.reshape(-1))
        b_adv = torch.as_tensor(adv.reshape(-1))
        b_ret = torch.as_tensor(ret.reshape(-1))
        b_adv = (b_adv - b_adv.mean()) / (b_adv.std() + 1e-8)
        stats = {'entropy': [], 'kl': [], 'clip': [], 'vloss': [], 'bc': []}
        for _ in range(args.epochs):
            order = torch.randperm(len(b_obs))
            for s in range(0, len(order), args.minibatch):
                idx = order[s:s + args.minibatch]
                dists = heads(policy(b_obs[idx]))
                logp = sum(dist.log_prob(b_act[idx, i]) for i, dist in enumerate(dists))
                entropy = sum(dist.entropy() for dist in dists).mean()
                ratio = torch.exp(logp - b_logp[idx])
                a = b_adv[idx]
                pg = -torch.min(ratio * a, torch.clamp(ratio, 1 - args.clip, 1 + args.clip) * a).mean()
                vloss = ((value(b_obs[idx]).squeeze(1) - b_ret[idx]) ** 2).mean()
                loss = pg + 0.5 * vloss - args.entropy * entropy
                if demos is not None:  # and keep close to what the rule bots would do, less so as it goes
                    j = torch.randint(len(demos[0]), (args.bc_batch,))
                    bc = (clone.losses(policy, demos[0][j], demos[1][j]) * demos[2][j]).sum() / demos[2][j].sum()
                    loss = loss + bc_coef * bc
                    stats['bc'].append(bc.item())
                opt.zero_grad()
                loss.backward()
                nn.utils.clip_grad_norm_(list(policy.parameters()) + list(value.parameters()), 0.5)
                opt.step()
                with torch.no_grad():
                    stats['entropy'].append(entropy.item())
                    stats['kl'].append(((ratio - 1) - torch.log(ratio)).mean().item())
                    stats['clip'].append(((ratio - 1).abs() > args.clip).float().mean().item())
                    stats['vloss'].append(vloss.item())
        recent = finished[-500:]
        mean = lambda k: float(np.mean([f[k] for f in recent])) if recent else 0.0
        row = [update, steps, round((time.time() - start) / 60, 2), round(mean(0), 3), round(mean(1), 1), round(mean(2), 1), round(mean(3), 3),
               round(np.mean(stats['entropy']), 3), round(np.mean(stats['kl']), 4), round(np.mean(stats['clip']), 3),
               round(np.mean(stats['vloss']), 3), int(T * n / (time.time() - t0))]
        out.writerow(row)
        log.flush()
        if update % 5 == 1:
            print(f'update {update} steps {steps} min {row[2]} return {row[3]} length {row[4]} xp {row[5]} tiers {row[6]} entropy {row[7]} kl {row[8]} sps {row[11]}' + (f" imitation {np.mean(stats['bc']):.3f} x {bc_coef:.2f}" if stats['bc'] else ''), flush=True)
        if update % 20 == 0:
            export(policy, d, steps, os.path.join(args.out, 'policy.json'), sample_obs)
    export(policy, d, steps, os.path.join(args.out, 'policy.json'), sample_obs)
    torch.save({'policy': policy.state_dict(), 'value': value.state_dict()}, os.path.join(args.out, 'checkpoint.pt'))
    for g in gyms:
        g.close()
    print('wrote', os.path.join(args.out, 'policy.json'))


if __name__ == '__main__':
    main()
