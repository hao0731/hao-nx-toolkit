export interface LintExecutorSchema {
  format?:
    | 'stylish'
    | 'codeframe'
    | 'json'
    | 'checkstyle'
    | 'codeclimate'
    | 'summary'
    | 'markdown'
    | 'github-actions'
    | 'junit';
}
