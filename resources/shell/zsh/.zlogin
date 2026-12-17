__ac_source .zlogin
# Done: child zsh processes read the user's files directly.
if [[ $__ac_user != $HOME || -n $AGENT_CONTROL_ZDOTDIR ]]; then ZDOTDIR=$__ac_user; else unset ZDOTDIR; fi
unset AGENT_CONTROL_ZDOTDIR __ac_ours
unfunction __ac_source
