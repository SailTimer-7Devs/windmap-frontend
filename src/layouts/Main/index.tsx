import type { ReactElement } from 'react'

import { isWindTutorial } from 'lib/windTutorial'

import { Outlet } from 'react-router'

function MainLayout(): ReactElement {
  return (
    <div className={`relative w-full ${isWindTutorial ? 'h-full' : 'h-dvh'} flex items-center justify-center`}>
      <Outlet />
    </div>
  )
}

export default MainLayout
