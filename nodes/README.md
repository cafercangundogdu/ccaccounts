# nodes

A Claude Code plugin that shows the agents on your other computers beside the chat. It needs the `ccaccounts` command, with at least one node added (`ccaccounts node add NAME USER@HOST`), and `jq`.

- `/nodes` opens a live pane: the agents on this computer and on every node. Press one on a node to read its conversation or stop it, or type a task under a node to start an agent there.
- The status line says how many agents are active on your nodes, and how many wait for you.
- Every node is an agent type, `nodes:NAME`, so Claude can hand it a task like any subagent.
- When Claude lists agents, the ones on your nodes are included.

It runs `ccaccounts node ...` on this computer, which uses your own SSH. Start a new session after adding a node to get its agent type.
