import { existsSync } from 'node:fs'
import { configApp } from '@adonisjs/eslint-config'
import { react } from '@adonisjs/eslint-config/react'
import { astGrep } from '@adonisjs/eslint-ast-grep'

const flow = existsSync('node_modules/@adonisplus/flow/rules')
  ? astGrep('@adonisplus/flow/rules')
  : []

export default configApp({ ignores: ['.adonisjs/**', 'tmp/**'] }, ...flow, ...react)
