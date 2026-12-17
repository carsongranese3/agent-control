# Agent Control shell integration for bash (docs/api.md §2 Terminal). Started with --init-file, so do a login
# shell's reading ourselves, then add VS Code's OSC 633 marks (see ../zsh/.zshrc).
[ -r /etc/profile ] && . /etc/profile
for __ac_f in ~/.bash_profile ~/.bash_login ~/.profile; do [ -r "$__ac_f" ] && { . "$__ac_f"; break; }; done
unset __ac_f

# Escape `\`, `;` and every control byte (an ESC or BEL in a folder name would otherwise end the mark early).
__ac_esc() {
  local s=$1 out= c h i
  for (( i = 0; i < ${#s}; i++ )); do
    c=${s:i:1}
    case $c in
      \\) out+='\\' ;;
      ';') out+='\x3b' ;;
      [[:cntrl:]]) printf -v h '\\x%02x' "'$c"; out+=$h ;;
      *) out+=$c ;;
    esac
  done
  printf '%s' "$out"
}
__ac_ran=0
__ac_at_prompt=0
__ac_debug() {
  # PROMPT_COMMAND's first part: the prompt is being drawn, not a user command.
  [[ $BASH_COMMAND == '__ac_status=$?' ]] && { __ac_at_prompt=0; return; }
  [ "$__ac_at_prompt" = 1 ] || return
  __ac_at_prompt=0
  __ac_ran=1
  local c
  c=$(HISTTIMEFORMAT= builtin history 1)
  c=${c#"${c%%[![:space:]0-9]*}"}
  printf '\e]633;E;%s\a\e]633;C\a' "$(__ac_esc "${c:-$BASH_COMMAND}")"
}
__ac_prompt() {
  [ "$__ac_ran" = 1 ] && printf '\e]633;D;%s\a' "$__ac_status"
  __ac_ran=0
  printf '\e]633;P;Cwd=%s\a' "$(__ac_esc "$PWD")"
  case $PS1 in *'633;A'*) ;; *) PS1='\[\e]633;A\a\]'"$PS1"'\[\e]633;B\a\]' ;; esac
  __ac_at_prompt=1
}
trap '__ac_debug' DEBUG
PROMPT_COMMAND='__ac_status=$?'"${PROMPT_COMMAND:+; $PROMPT_COMMAND}"'; __ac_prompt'
