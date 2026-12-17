# Agent Control shell integration (docs/api.md §2 Terminal). zsh reads its startup files from $ZDOTDIR, which
# main points here; each of ours sources the user's own file with their ZDOTDIR, then comes back.
__ac_ours=$ZDOTDIR
__ac_user=${AGENT_CONTROL_ZDOTDIR:-$HOME}
__ac_source() {
  ZDOTDIR=$__ac_user
  [[ -f $ZDOTDIR/$1 ]] && builtin source "$ZDOTDIR/$1"
  __ac_user=$ZDOTDIR # the user's file may move ZDOTDIR (e.g. ~/.config/zsh)
  ZDOTDIR=$__ac_ours
}
__ac_source .zshenv
