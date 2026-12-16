# nodes

A Claude Code plugin that shows the agents on your other computers beside the chat. It needs the `ccaccounts` command, with at least one node added (`ccaccounts node add NAME USER@HOST`), and `jq`.

- `/nodes`, or ctrl+x n, opens a live pane (and closes it): the agents on this computer and on every node, with what each is doing now, its model and context size.
  - Press an agent to read its conversation, then **Open** to work in it in this terminal (ctrl+z leaves it running and brings you back). A session that is open in another terminal opens as a copy.
  - **Send to NODE** copies a conversation of this computer to a node.
  - **+ New agent** starts one on that computer: task, folder, model, effort.
- The status line says how many agents are active on your nodes, and how many wait for you.
- Every node is an agent type, `nodes:NAME`, so any session can run subagents there ("run these three in parallel on office"). The agent on the node answers directly: no model runs on this computer for it. Its progress shows in the subagent's row, a message to it goes on in the same conversation (while it works, it reads the message at its next step and loses no work), and stopping it stops it there.
  - It works in the same project folder on the node (`~/projects/x` here is `~/projects/x` there), or in the node's own folder if that one is missing. It sees the node's files: push your changes first.
  - Say which model, effort or folder you want; without that, the node's defaults apply.
- When Claude lists agents, the ones on your nodes are included.

It runs `ccaccounts node ...` on this computer, which uses your own SSH. Start a new session after adding a node to get its agent type.
