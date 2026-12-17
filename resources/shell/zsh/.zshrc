[[ $HISTFILE == $__ac_ours/* ]] && HISTFILE=$__ac_user/.zsh_history # /etc/zshrc pointed it at our ZDOTDIR
__ac_source .zshrc

# VS Code's OSC 633 marks: A prompt start, B prompt end, E command line, C output start, D;<exit> done, P;Cwd=<dir>.
# Escape `\`, `;` and every control byte (an ESC or BEL in a folder name would otherwise end the mark early).
__ac_esc() {
  local s=$1 out= c h i
  for (( i = 1; i <= ${#s}; i++ )); do
    c=${s[i]}
    case $c in
      \\) out+='\\' ;;
      ';') out+='\x3b' ;;
      [[:cntrl:]]) builtin printf -v h '\\x%02x' "'$c"; out+=$h ;;
      *) out+=$c ;;
    esac
  done
  builtin print -rn -- "$out"
}
__ac_ran=0
__ac_status() { # first precmd, so $? is still the command's
  local code=$?
  (( __ac_ran )) && builtin printf '\e]633;D;%s\a' "$code"
  __ac_ran=0
}
__ac_prompt() { # last precmd, so themes that rebuild PS1 get wrapped too
  builtin printf '\e]633;P;Cwd=%s\a' "$(__ac_esc "$PWD")"
  [[ $PS1 == *$'\e]633;A'* ]] || PS1=$'%{\e]633;A\a%}'"$PS1"$'%{\e]633;B\a%}'
}
__ac_preexec() {
  builtin printf '\e]633;E;%s\a\e]633;C\a' "$(__ac_esc "$1")"
  __ac_ran=1
}
precmd_functions=(__ac_status $precmd_functions __ac_prompt)
preexec_functions+=(__ac_preexec)
