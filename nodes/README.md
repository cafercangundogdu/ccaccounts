# nodes

A Claude Code plugin that shows the agents on your other computers beside the chat. It needs the `ccaccounts` command, with at least one node added (`ccaccounts node add NAME USER@HOST`), and `jq`.

- `/nodes` opens a live pane: the agents on this computer and on every node, with what each is doing now, its model and context size.
  - Press an agent to read its conversation, then **Open** to work in it in this terminal (ctrl+z leaves it running and brings you back). A session that is open in another terminal opens as a copy.
  - **Send to NODE** copies a conversation of this computer to a node.
  - **+ New agent** starts one on that computer: task, folder, model.
- The status line says how many agents are active on your nodes, and how many wait for you.
- Every node is an agent type, `nodes:NAME`, so Claude can hand it a task like any subagent.
- When Claude lists agents, the ones on your nodes are included.

It runs `ccaccounts node ...` on this computer, which uses your own SSH. Start a new session after adding a node to get its agent type.
