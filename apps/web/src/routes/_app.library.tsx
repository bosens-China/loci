import { createFileRoute, redirect } from '@tanstack/react-router'
import { canonicalDocumentSearch, parseDocumentSearch } from '@/routing'

export const Route = createFileRoute('/_app/library')({
  beforeLoad: ({ location }) => {
    throw redirect({
      to: '/documents',
      search: canonicalDocumentSearch(parseDocumentSearch(location.search))
    })
  }
})
